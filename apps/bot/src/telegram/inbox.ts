import type { DatabaseSync } from "node:sqlite"
import { type Bot, BotError } from "grammy"
import type { Update } from "grammy/types"
import { z } from "zod"
import { AdminError } from "../admin/store.js"
import type { Logger } from "../logging.js"

const message = z.object({
  message_id: z.int(),
  chat: z.object({ id: z.int(), type: z.enum(["private", "group", "supergroup", "channel"]) }),
})
const callback = z.object({ id: z.string(), from: z.object({ id: z.int() }) })
const envelope = z.looseObject({ update_id: z.int().nonnegative() })
const retention = 25 * 60 * 60_000

/** A receipt covers both transports: Telegram can resend the last poll batch after a switch. */
export class TelegramInbox {
  readonly #running = new Set<Promise<void>>()
  #stopped = false
  #scheduled = false

  constructor(
    private readonly db: DatabaseSync,
    private readonly bot: Bot,
    private readonly logger: Logger,
  ) {}

  private prune() {
    this.db
      .prepare("DELETE FROM telegram_updates WHERE payload IS NULL AND received < ?")
      .run(Date.now() - retention)
  }

  // Commit the whole batch before the runner advances its offset. A storage failure
  // must retry the fetch, not acknowledge a partially recorded batch.
  recordPollBatch(updates: Update[]) {
    const duplicates: Update[] = []
    this.db.exec("BEGIN IMMEDIATE")
    try {
      this.prune()
      const insert = this.db.prepare(`INSERT INTO telegram_updates(bot_id, update_id, received)
        VALUES (?, ?, ?) ON CONFLICT(bot_id, update_id) DO NOTHING`)
      for (const update of updates) {
        if (!insert.run(this.bot.botInfo.id, update.update_id, Date.now()).changes)
          duplicates.push(update)
      }
      this.db.exec("COMMIT")
      return duplicates
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
  }

  enqueue(input: unknown, channelImages: boolean) {
    const { update_id: id, ...data } = envelope.parse(input)
    const fields = Object.keys(data)
    const type = fields[0]
    if (!type || fields.length !== 1) throw new AdminError(400, "Invalid Telegram update")
    // Telegram can still send updates created before allowed_updates changed.
    if (type === "message" || (type === "channel_post" && channelImages)) message.parse(data[type])
    else if (type === "callback_query") callback.parse(data.callback_query)
    else return

    this.prune()
    const botId = this.bot.botInfo.id
    if (
      this.db
        .prepare("SELECT 1 FROM telegram_updates WHERE bot_id=? AND update_id=?")
        .get(botId, id)
    )
      return
    if (
      this.db
        .prepare(
          "SELECT 1 FROM telegram_updates WHERE bot_id=? AND payload IS NOT NULL LIMIT 1 OFFSET 127",
        )
        .get(botId)
    )
      throw new AdminError(503, "Telegram inbox is full")
    this.db
      .prepare(
        "INSERT INTO telegram_updates(bot_id, update_id, received, payload) VALUES (?, ?, ?, ?)",
      )
      .run(botId, id, Date.now(), JSON.stringify(input))
    this.resume()
  }

  resume() {
    if (this.#stopped || this.#scheduled) return
    this.#scheduled = true
    setImmediate(() => {
      this.#scheduled = false
      try {
        while (!this.#stopped && this.#running.size < 16) {
          const next = this.db
            .prepare(`SELECT id, payload FROM telegram_updates
            WHERE bot_id=? AND payload IS NOT NULL ORDER BY id LIMIT 1`)
            .get(this.bot.botInfo.id)
          if (!next) break
          const update = JSON.parse(String(next.payload)) as Update
          // Claim before calling middleware. Never replay an uncertain command or tool submission.
          this.db
            .prepare("UPDATE telegram_updates SET payload=NULL, received=? WHERE id=?")
            .run(Date.now(), Number(next.id))
          const task = this.dispatch(update)
            .catch(() => {
              this.logger.error("Telegram update failed", {
                "event.name": "telegram.update.failed",
              })
            })
            .finally(() => {
              this.#running.delete(task)
              this.resume()
            })
          this.#running.add(task)
        }
      } catch {
        this.logger.error("Could not read the Telegram inbox", {
          "event.name": "telegram.inbox.failed",
        })
      }
    })
  }

  private async dispatch(update: Update) {
    try {
      await this.bot.handleUpdate(update)
    } catch (error) {
      if (!(error instanceof BotError)) throw error
      await this.bot.errorHandler(error)
    }
  }

  async stop() {
    this.#stopped = true
    await Promise.allSettled(this.#running)
  }
}
