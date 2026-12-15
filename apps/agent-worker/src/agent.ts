import { DurableObject } from "cloudflare:workers"
import type { Wake } from "@earendil-works/pi-durable"
import { authenticated, decode, type Envelope, envelope } from "../../bot/src/agent/bridge/wire.js"
import { openAgent } from "../../bot/src/agent/bridge/worker.js"
import { largeRows } from "./large-rows.js"
import { isMigrated, migrateChat } from "./migration.js"

interface Env {
  TOKEN: string
  CHATS: DurableObjectNamespace<Chat>
}
const empty = (status: number) => new Response(null, { status })
const heartbeatMs = 5000

export default {
  async fetch(request, env) {
    if (!authenticated(env.TOKEN, request.headers.get("authorization"))) return empty(401)
    const url = new URL(request.url)
    if (request.method === "GET" && url.pathname === "/ready") return empty(200)
    if (
      request.method !== "POST" ||
      url.pathname !== "/rpc" ||
      request.headers.get("content-type") !== "application/json"
    )
      return empty(400)
    const id = request.headers.get("x-sumire-chat")
    if (!id || !/^-?[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) return empty(400)
    try {
      return await env.CHATS.getByName(id).fetch(request)
    } catch {
      return empty(503)
    }
  },
} satisfies ExportedHandler<Env>

type Binding = Pick<Envelope, "owner" | "chatId">
type Active = Awaited<ReturnType<typeof openAgent>> & Binding

export class Chat extends DurableObject<Env> {
  private current?: Active

  private async arm({ active, at }: Wake) {
    const time = Math.min(active ? Date.now() + heartbeatMs : Infinity, at ?? Infinity)
    if (Number.isFinite(time)) await this.ctx.storage.setAlarm(time)
    else await this.ctx.storage.deleteAlarm()
  }

  private async open(binding: Binding) {
    if (this.current?.owner === binding.owner) return this.current
    if (this.current) throw new Error("Another owner is active")
    if (!isMigrated(this.ctx.storage)) throw new Error("Chat migration not verified")
    const { chatId, owner } = binding
    const runtime = await openAgent(
      largeRows(this.ctx.storage),
      chatId,
      owner,
      this.env.TOKEN,
      (wake) => {
        if (this.current?.owner === owner)
          void this.arm(wake).catch(() => this.ctx.abort("Alarm failed"))
      },
      async () => {
        if (this.current?.owner === owner) {
          this.current = undefined
          await this.ctx.storage.delete("binding")
          await this.ctx.storage.deleteAlarm()
        }
      },
    )
    this.current = { ...runtime, chatId, owner }
    await this.ctx.storage.put("binding", { chatId, owner })
    await this.arm(runtime.harness.wake())
    runtime.harness.resume()
    return this.current
  }

  override async alarm() {
    const binding = await this.ctx.storage.get<Binding>("binding")
    if (!binding) return
    // A restarted host assigns a new owner only after global migration checks.
    // A stale alarm cannot create a host grant. workerd bounds failed alarm retries.
    const active = await this.ctx.blockConcurrencyWhile(() => this.open(binding))
    await this.arm(active.harness.wake())
    active.harness.resume()
  }

  override async fetch(request: Request) {
    const message = await decode(request.body)
      .then((value) => envelope.parse(value))
      .catch(() => undefined)
    if (!message || !this.ctx.id.equals(this.env.CHATS.idFromName(String(message.chatId))))
      return empty(400)
    const { op, data, owner } = message
    if (op === "migrate" || op === "detach" || op === "reset") {
      return this.ctx.blockConcurrencyWhile(async () => {
        if (op === "migrate") {
          if (this.current) return empty(409)
          return Response.json(await migrateChat(this.ctx.storage, data))
        }
        await this.current?.handle.detach()
        await this.current?.session.dispose()
        await this.ctx.storage.deleteAlarm()
        await this.ctx.storage.delete("binding")
        if (op === "reset") await this.ctx.storage.deleteAll()
        return empty(204)
      })
    }
    if (!op.startsWith("session.")) return empty(404)
    // Never hold the input gate across a turn: delivery callbacks and explicit
    // cancellation must be able to enter this object while the stream is open.
    const active = this.current ?? (await this.ctx.blockConcurrencyWhile(() => this.open(message)))
    if (active.owner !== owner) return empty(409)
    if (op === "session.call") await this.arm({ ...active.harness.wake(), active: true })
    return active.handle(op, data, request.signal)
  }
}
