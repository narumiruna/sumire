import { timingSafeEqual } from "node:crypto"
import type { RunnerHandle } from "@grammyjs/runner"
import type { TelegramMode, TelegramTransportStatus } from "@narumitw/sumire-contracts"
import type { Bot } from "grammy"
import { AdminError, type AdminStore, token } from "../admin/store.js"
import type { Logger } from "../logging.js"
import { TelegramInbox } from "./inbox.js"
import { allowedUpdates, runTelegramPolling } from "./polling.js"

export const telegramWebhookPath = "/telegram/webhook"

function registrationSignal() {
  return AbortSignal.timeout(10_000) as unknown as Parameters<Bot["api"]["deleteWebhook"]>[1]
}

/** The bot lifetime spans multiple polling runners and webhook registrations. */
export class TelegramTransport {
  readonly #inbox: TelegramInbox
  readonly #url: string | null
  #mode: TelegramMode = "polling"
  #runner?: RunnerHandle
  #secret?: string
  #ready = false
  #stopping = false
  #transition?: Promise<void>
  #finish!: (failure?: unknown) => void
  readonly #lifetime = new Promise<unknown>((resolve) => {
    this.#finish = resolve
  })

  constructor(
    private readonly bot: Bot,
    private readonly store: AdminStore,
    private readonly logger: Logger,
    origin: string,
    private readonly channelImages: boolean,
  ) {
    this.#inbox = new TelegramInbox(store.db, bot, logger)
    const url = new URL(origin)
    this.#url =
      url.protocol === "https:" && ["", "80", "88", "8443"].includes(url.port)
        ? new URL(telegramWebhookPath, origin).href
        : null
  }

  status(): TelegramTransportStatus {
    return {
      mode: this.#mode,
      active: this.#runner ? "polling" : this.#secret ? "webhook" : null,
      webhookUrl: this.#url,
      switching: !this.#ready || Boolean(this.#transition) || this.#stopping,
    }
  }

  async start() {
    const row = this.store.db
      .prepare("SELECT mode FROM telegram_transport WHERE bot_id=?")
      .get(this.bot.botInfo.id)
    this.#mode = row?.mode === "webhook" ? "webhook" : "polling"
    this.#inbox.resume()
    this.#transition = this.activate(this.#mode)
    try {
      await this.#transition
    } catch {
      // Keep the WebUI available to repair a saved webhook after an origin change.
      if (this.#mode === "polling") throw new Error("Could not initialize Telegram polling")
      this.logger.error("Could not initialize Telegram webhook", {
        "event.name": "telegram.webhook.failed",
      })
    } finally {
      this.#transition = undefined
      this.#ready = true
    }
  }

  async wait() {
    const failure = await this.#lifetime
    if (failure) throw failure
  }

  async change(mode: TelegramMode, expectedMode: TelegramMode, actor: string) {
    const { active, switching } = this.status()
    if (switching || expectedMode !== this.#mode)
      throw new AdminError(409, "Refresh Telegram settings")
    if (mode === "webhook" && !this.#url)
      throw new AdminError(400, "A public HTTPS origin is required")
    if (mode === active && mode === this.#mode) return this.status()
    this.#transition = this.apply(mode, actor)
    try {
      await this.#transition
    } finally {
      this.#transition = undefined
    }
    return this.status()
  }

  private async apply(mode: TelegramMode, actor: string) {
    const audit = (outcome: string) =>
      this.store.audit(
        actor,
        "telegram.transport.change",
        this.store.snapshot().revision,
        outcome,
        mode,
      )
    try {
      await this.activate(mode)
      if (this.#stopping) throw new Error("Stopping")
      const db = this.store.db
      db.exec("BEGIN IMMEDIATE")
      try {
        db.prepare("INSERT OR REPLACE INTO telegram_transport(bot_id, mode) VALUES (?, ?)").run(
          this.bot.botInfo.id,
          mode,
        )
        audit("saved")
        db.exec("COMMIT")
      } catch (error) {
        db.exec("ROLLBACK")
        throw error
      }
      this.#mode = mode
    } catch {
      // A timed-out API call might have succeeded remotely. Reconcile before resuming intake.
      if (!this.#stopping && mode !== this.#mode) {
        try {
          await this.activate(this.#mode)
        } catch {
          this.logger.error("Could not restore Telegram transport", {
            "event.name": "telegram.transport.restore_failed",
          })
        }
      }
      audit("failed")
      throw new AdminError(502, "Could not apply Telegram transport")
    }
  }

  private async activate(mode: TelegramMode) {
    this.#secret = undefined
    const previous = this.#runner
    this.#runner = undefined
    if (previous) await previous.stop()
    if (this.#stopping) return
    if (mode === "webhook") {
      if (!this.#url) throw new Error("No HTTPS webhook URL")
      const secret = token()
      await this.bot.api.setWebhook(
        this.#url,
        {
          secret_token: secret,
          drop_pending_updates: false,
          allowed_updates: allowedUpdates(this.channelImages),
          max_connections: 1,
        },
        registrationSignal(),
      )
      if (!this.#stopping) this.#secret = secret
    } else {
      await this.bot.api.deleteWebhook({ drop_pending_updates: false }, registrationSignal())
      if (this.#stopping) return
      const runner = runTelegramPolling(this.bot, this.logger, this.channelImages, this.#inbox)
      this.#runner = runner
      void runner.task()?.then(
        () => {
          if (this.#runner === runner) this.#finish()
        },
        (error: unknown) => {
          if (this.#runner === runner) this.#finish(error)
        },
      )
    }
  }

  async receive(header: string | string[] | undefined, read: () => Promise<unknown>) {
    const secret = this.#secret
    if (!secret) throw new AdminError(404, "Not found")
    if (
      typeof header !== "string" ||
      Buffer.byteLength(header) !== secret.length ||
      !timingSafeEqual(Buffer.from(header), Buffer.from(secret))
    )
      throw new AdminError(403, "Invalid webhook credentials")
    const update = await read()
    if (this.#secret !== secret) throw new AdminError(503, "Telegram transport changed")
    this.#inbox.enqueue(update, this.channelImages)
  }

  async stop() {
    this.#stopping = true
    this.#secret = undefined
    const drained = this.#inbox.stop()
    const runner = this.#runner
    this.#runner = undefined
    try {
      await Promise.all([this.#transition?.catch(() => {}), runner?.stop()])
    } finally {
      await drained
      this.#finish()
    }
  }
}
