import { DurableObject } from "cloudflare:workers"
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import {
  AssistantEntry,
  ConversationBusy,
  type ConversationId,
  UserEntry,
  type Wake,
} from "@earendil-works/pi-durable"
import { authorized, type Command, parseCommand } from "./protocol.js"
import { openChat } from "./runtime.js"
import { streamAnswer } from "./stream.js"

interface Env {
  TOKEN: string
  CHATS: DurableObjectNamespace<Chat>
}

const heartbeatMs = 5000
const empty = (status: number) => new Response(null, { status })

export default {
  async fetch(request, env) {
    if (!authorized(env.TOKEN, request.headers.get("authorization"))) return empty(401)
    const path = new URL(request.url).pathname
    if (request.method === "GET" && path === "/ready") return empty(204)
    const id = /^\/chats\/(-?[1-9]\d*)$/.exec(path)?.[1]
    if (!id || !Number.isSafeInteger(Number(id))) return empty(404)
    if (request.method !== "POST") return empty(405)
    if (request.headers.get("content-type") !== "application/json") return empty(415)
    const command = await parseCommand(request).catch(() => undefined)
    if (!command) return empty(400)
    try {
      return await env.CHATS.getByName(id).run(command)
    } catch {
      return empty(503)
    }
  },
} satisfies ExportedHandler<Env>

export class Chat extends DurableObject<Env> {
  private chat!: Awaited<ReturnType<typeof openChat>>

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    void ctx.blockConcurrencyWhile(async () => {
      const current = await ctx.storage.getAlarm()
      await ctx.storage.setAlarm(Math.min(current ?? Infinity, Date.now() + heartbeatMs))
      this.chat = await openChat(ctx.storage, env.TOKEN, (wake) => {
        void this.arm(wake).catch(() => ctx.abort("Cannot schedule recovery"))
      })
      await this.arm(this.chat.harness.wake())
      this.chat.harness.resume()
    })
  }

  // Pi reports changes after commit. Arm before admission too, so a crash in between cannot strand a turn.
  private async arm({ active, at }: Wake) {
    const next = Math.min(active ? Date.now() + heartbeatMs : Infinity, at ?? Infinity)
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next)
    else await this.ctx.storage.deleteAlarm()
  }

  override async alarm() {
    await this.arm(this.chat.harness.wake())
    this.chat.harness.resume()
  }

  run(command: Command) {
    // Serialize the check and abort with admissions, never the streamed model turn.
    return this.ctx.blockConcurrencyWhile(async () => {
      const { harness, root } = this.chat
      const target =
        command.conversation === undefined
          ? root
          : await harness.conversation(command.conversation as ConversationId, context)
      if (!target) return empty(404)
      const { requestId } = command
      const input = await target.commit(
        (tx) => tx.submissionByRequest(target.id, requestId),
        context,
      )
      if (command.op === "submit") {
        // Pi deduplicates by ID alone. Do not serve a previous answer for a different payload.
        if (input) {
          if (input.type !== "input" || !input.entry) return empty(409)
          const id = input.entry
          const entry = await target.commit((tx) => tx.entry(UserEntry, id), context)
          const user = entry?.model?.[0]
          if (
            entry?.conversationId !== target.id ||
            user?.role !== "user" ||
            user.content !== command.text
          )
            return empty(409)
        }
        await this.arm({ ...harness.wake(), active: true })
        try {
          const submission = await target.submit(
            {
              type: "input",
              content: command.text,
              requestId,
              whenBusy: "reject",
            },
            context,
          )
          return streamAnswer(target, submission)
        } catch (error) {
          if (error instanceof ConversationBusy) return empty(409)
          throw error
        } finally {
          await this.arm(harness.wake())
        }
      }
      if (input?.type !== "input") return empty(404)
      if (command.op === "cancel") {
        if (input.status !== "placed") return empty(409)
        await this.arm({ ...harness.wake(), active: true })
        await target.abort(context)
        await this.arm(harness.wake())
        return empty(204)
      }
      if (input.status !== "done") return empty(409)
      const answer = await target.commit((tx) => tx.entry(AssistantEntry, input.answer), context)
      if (answer?.conversationId !== target.id) return empty(409)
      const branch = await target.fork(answer.id, { ownership: { kind: "ownerless" } }, context)
      return Response.json({ conversation: branch.id })
    })
  }
}
