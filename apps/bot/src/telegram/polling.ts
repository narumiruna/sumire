import { type RunnerHandle, run } from "@grammyjs/runner"
import { type Bot, type BotError, GrammyError, HttpError } from "grammy"

import type { Update } from "grammy/types"
import type { Logger } from "../logging.js"
import type { TelegramInbox } from "./inbox.js"

const retryIntervalMs = 5_000
const warningIntervalMs = 60_000

export function allowedUpdates(channelImagesEnabled: boolean) {
  return channelImagesEnabled
    ? (["message", "callback_query", "channel_post"] as const)
    : (["message", "callback_query"] as const)
}

export function runTelegramPolling(
  bot: Bot,
  logger: Logger,
  channelImagesEnabled = false,
  inbox?: TelegramInbox,
): RunnerHandle {
  let failures = 0
  let lastWarningAt = 0
  const duplicates = new WeakSet<Update>()

  return run(
    {
      init: () => bot.init(),
      async handleUpdate(update: Update) {
        if (!duplicates.has(update)) await bot.handleUpdate(update)
      },
      errorHandler: (error: BotError) => bot.errorHandler(error),
      api: {
        async getUpdates(args, signal) {
          // The runner may finish a retry delay after shutdown was requested.
          if (signal.aborted) throw new Error("Telegram polling stopped")
          try {
            const updates = await bot.api.getUpdates(args, signal)
            if (signal.aborted) throw new Error("Telegram polling stopped")
            // Keep duplicates in the batch so the runner acknowledges their offsets too.
            if (inbox && updates.length)
              for (const update of inbox.recordPollBatch(updates)) duplicates.add(update)
            if (failures > 0) {
              logger.info("Telegram polling recovered", {
                "event.name": "telegram.polling.recovered",
                failures,
              })
            }
            failures = 0
            return updates
          } catch (error) {
            if (signal.aborted) throw error
            // Let the application report fatal configuration errors and exit.
            if (
              error instanceof GrammyError &&
              (error.error_code === 401 || error.error_code === 409)
            ) {
              throw error
            }
            failures++
            const now = Date.now()
            if (failures === 1 || now - lastWarningAt >= warningIntervalMs) {
              lastWarningAt = now
              const cause = error instanceof HttpError ? error.error : error
              logger.warn("Telegram polling failed; retrying automatically", {
                "event.name": "telegram.polling.failed",
                failures,
                error: cause,
              })
            }
            throw error
          }
        },
      },
    },
    {
      runner: {
        fetch: {
          allowed_updates: allowedUpdates(channelImagesEnabled),
        },
        // Avoid the runner's raw console output, which can expose bot tokens.
        silent: true,
        // Unbounded exponential delays can leave a recovered connection idle for hours.
        retryInterval: retryIntervalMs,
      },
      sink: { concurrency: 16 },
    },
  )
}
