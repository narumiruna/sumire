import { randomUUID } from "node:crypto"
import { lstat, mkdir, readFile, rm } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { setTimeout as delay } from "node:timers/promises"
import type { Logger } from "../../logging.js"
import { GeneratedMediaFiles } from "../durable/media.js"
import { prepareGrants, verifyPending } from "./grants.js"
import { type Capabilities, HostChat } from "./host-chat.js"
import { migrateChat } from "./migration.js"
import { createRemoteSession } from "./session-node.js"
import { authenticated, decode, envelope, limit, post, result } from "./wire.js"

const endpoint = "http://agent:8787"

export class AgentHost {
  readonly #chats = new Map<number, HostChat>()
  readonly #verified = new Set<number>()
  #ready = false
  #lock?: DatabaseSync
  #root?: string

  static async fromVolume(logger: Logger) {
    return new AgentHost(await readFile("/run/bridge/token", "utf8"), logger)
  }
  readonly #server = createServer(
    { requestTimeout: 30_000, headersTimeout: 10_000 },
    (req, res) => {
      void this.serve(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(403).end()
        else res.destroy()
      })
    },
  )

  constructor(
    private readonly token: string,
    private readonly logger: Logger,
  ) {
    if (!authenticated(token, `Bearer ${token}`)) throw new Error("Invalid bridge token")
    this.#server.maxConnections = 256
  }

  async start() {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(`${endpoint}/ready`, {
          headers: { authorization: `Bearer ${this.token}` },
          redirect: "error",
          signal: AbortSignal.timeout(2000),
        })
        await response.body?.cancel()
        if (response.status !== 200) throw new Error("Agent readiness check failed")
        break
      } catch (error) {
        if (attempt >= 29) throw error
        await delay(500)
      }
    }
    await new Promise<void>((resolve, reject) => {
      this.#server.once("error", reject)
      this.#server.listen(8788, "0.0.0.0", () => {
        this.#server.off("error", reject)
        resolve()
      })
    })
  }

  private async serve(req: IncomingMessage, res: ServerResponse) {
    if (
      !this.#ready ||
      req.method !== "POST" ||
      req.url !== "/rpc" ||
      req.headers["content-type"] !== "application/json" ||
      !authenticated(this.token, req.headers.authorization)
    ) {
      res.writeHead(401, { Connection: "close" }).end()
      return
    }
    const cancelled = new AbortController()
    res.on("close", () => {
      if (!res.writableFinished) cancelled.abort()
    })
    const body = Readable.toWeb(req) as ReadableStream<Uint8Array>
    const message = envelope.parse(await decode(body, limit))
    const chat = this.#chats.get(message.chatId)
    if (!chat || message.owner !== chat.owner) {
      res.writeHead(409).end()
      return
    }
    const response = await chat.dispatch(message, cancelled.signal)
    res.writeHead(response.status, Object.fromEntries(response.headers))
    if (response.body) await pipeline(Readable.fromWeb(response.body), res)
    else res.end()
  }

  private command(chatId: number, op: string, data: unknown) {
    return post(
      `${endpoint}/rpc`,
      this.token,
      { chatId, owner: randomUUID(), op, data },
      AbortSignal.timeout(60_000),
    ).then(result)
  }

  async migrate(root: string, chatIds: number[]) {
    if (this.#lock) throw new Error("Migration requires offline admission")
    await mkdir(root, { recursive: true, mode: 0o700 })
    // A second host must not detach the live owner, including during startup.
    this.#lock = new DatabaseSync(path.join(root, ".agent-owner.sqlite"), { timeout: 0 })
    this.#lock.exec(`PRAGMA locking_mode=EXCLUSIVE;
      BEGIN EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS inventory(chat INTEGER PRIMARY KEY,identity TEXT) STRICT;
      COMMIT;`)
    this.#root = root
    const chats = new Set(chatIds)
    for (const { chat, identity } of this.#lock.prepare("SELECT * FROM inventory").all()) {
      if (typeof chat !== "number" || !Number.isSafeInteger(chat) || !chat)
        throw new Error("Invalid chat inventory")
      if (identity === null) {
        await this.finishReset(chat, root, this.#lock)
        chats.delete(chat)
      } else if (!chats.has(chat)) throw new Error("Missing registered chat state")
    }
    for (const chatId of chats)
      await this.prepare(chatId, path.join(root, String(chatId), "durable"))
    this.#ready = true
  }

  private async prepare(chatId: number, directory: string) {
    const db = this.#lock
    if (!db || !this.#root || directory !== path.join(this.#root, String(chatId), "durable"))
      throw new Error("Wrong chat directory")
    const prior = db.prepare("SELECT identity FROM inventory WHERE chat=?").get(chatId)
    if (prior?.identity === null) throw new Error("Chat reset is incomplete")
    await mkdir(path.dirname(directory), { recursive: true, mode: 0o700 })
    if (!(await lstat(path.dirname(directory))).isDirectory())
      throw new Error("Invalid chat directory")
    await mkdir(directory, { recursive: true, mode: 0o700 })
    if (!(await lstat(directory)).isDirectory()) throw new Error("Invalid chat state directory")
    const file = path.join(directory, "session.sqlite")
    const legacy = await lstat(file).catch((error) => {
      if (error.code !== "ENOENT") throw error
      return undefined
    })
    if (legacy && !legacy.isFile()) throw new Error("Invalid legacy session")
    const source = legacy ? file : undefined
    await this.command(chatId, "detach", null)
    const receipt = await migrateChat(
      source,
      (data) => this.command(chatId, "migrate", data),
      path.join(directory, "agent-state.json"),
      (id, sealed, source) => {
        if (prior && (!sealed || prior.identity !== id)) throw new Error("Chat inventory mismatch")
        prepareGrants(directory, chatId, id, sealed, source)
      },
    )
    if (!receipt.recovery) throw new Error("Missing recovery inventory")
    verifyPending(directory, chatId, receipt.id, receipt.recovery)
    const files = new GeneratedMediaFiles(directory)
    for (const item of receipt.recovery.pending)
      for (const image of item.media ?? []) await files.read(image)
    if (!prior) db.prepare("INSERT INTO inventory VALUES (?,?)").run(chatId, receipt.id)
    this.#verified.add(chatId)
  }

  async reset(chatId: number) {
    if (!this.#ready || this.#chats.has(chatId)) throw new Error("Cannot reset an active owner")
    if (!this.#lock || !this.#root) throw new Error("Missing chat inventory")
    this.#verified.delete(chatId)
    // A NULL identity is a durable reset intent. Complete it before any
    // subsequent start can mistake the original session for an import.
    this.#lock.prepare("INSERT OR REPLACE INTO inventory VALUES (?,NULL)").run(chatId)
    await this.finishReset(chatId, this.#root, this.#lock)
  }

  private async finishReset(chatId: number, root: string, db: DatabaseSync) {
    const directory = path.join(root, String(chatId))
    const info = await lstat(directory).catch((error) => {
      if (error.code !== "ENOENT") throw error
      return undefined
    })
    if (info && !info.isDirectory()) throw new Error("Invalid reset directory")
    await this.command(chatId, "reset", null)
    for (const name of ["durable", "pi", "telegram-reply-index.json"])
      await rm(path.join(directory, name), { force: true, recursive: true })
    db.prepare("DELETE FROM inventory WHERE chat=?").run(chatId)
  }

  async open(host: Capabilities) {
    const { chatId } = host
    if (!this.#ready || this.#chats.has(chatId)) throw new Error("Chat owner unavailable")
    if (!this.#verified.has(chatId)) await this.prepare(chatId, host.directory)
    host.assertSessionPolicy()
    if (this.#chats.has(chatId)) throw new Error("Chat already open")
    const chat = new HostChat(host, this.logger)
    this.#chats.set(chatId, chat)
    const release = async () => {
      if (this.#chats.get(chatId) !== chat) return
      this.#chats.delete(chatId)
      await chat.close()
    }
    try {
      const handle = await createRemoteSession(async (op, data, signal) => {
        if (this.#chats.get(chatId) !== chat) throw new Error("Chat owner expired")
        // Session teardown must still reach a loaded Worker after policy revocation.
        const request = op === "session.call" ? chat.submission(data) : undefined
        try {
          const response = await post(
            `${endpoint}/rpc`,
            this.token,
            { op, data: request ?? data, owner: chat.owner, chatId },
            signal,
          )
          if (!response.ok) chat.abandon(request?.requestId)
          return response
        } catch (error) {
          chat.abandon(request?.requestId)
          throw error
        }
      })
      host.assertSessionPolicy()
      const abort = handle.abort.bind(handle)
      const dispose = handle.dispose.bind(handle)
      let closing: Promise<void> | undefined
      // An evicted owner cannot reopen using revoked permissions, even to abort.
      // Detach without reopening; DurableSession clears the old epoch on next open.
      const close = (revoked: boolean) =>
        (closing ??= Promise.resolve()
          .then(async () => {
            if (revoked) await this.command(chatId, "detach", null)
            else await dispose()
          })
          .catch((error) => {
            this.#verified.delete(chatId)
            throw error
          })
          .finally(release)
          .finally(host.cleanup))
      handle.abort = () => (host.currentEpoch() !== host.epoch ? close(true) : abort())
      handle.dispose = () => close(host.currentEpoch() !== host.epoch)
      return handle
    } catch (error) {
      this.#verified.delete(chatId)
      await release()
      throw error
    }
  }

  async close() {
    this.#ready = false
    const closed = new Promise<void>((resolve) => this.#server.close(() => resolve()))
    this.#server.closeAllConnections()
    await Promise.all([...this.#chats.values()].map((chat) => chat.close()))
    this.#chats.clear()
    await closed
    this.#lock?.close()
    this.#lock = undefined
    this.#root = undefined
  }
}
