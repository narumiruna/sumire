import { Bot } from "grammy"
import { vi } from "vitest"
import type { AdminStore } from "../../src/admin/store.js"
import { TelegramTransport } from "../../src/telegram/transport.js"
import { createTelegramBotInfo } from "./telegram-bot-info.js"

export function testTransport(
  store: AdminStore,
  origin = "https://admin.example.test",
  channelImages = false,
  id = 999,
) {
  const bot = new Bot("fixture", { botInfo: createTelegramBotInfo({ id }) })
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const handle = vi.spyOn(bot, "handleUpdate").mockResolvedValue(undefined)
  const register = vi.spyOn(bot.api, "setWebhook").mockResolvedValue(true)
  const remove = vi.spyOn(bot.api, "deleteWebhook").mockResolvedValue(true)
  const poll = vi.spyOn(bot.api, "getUpdates").mockImplementation(
    async (_args, signal) =>
      new Promise((_resolve, reject) => {
        const abort = () => reject(new Error("stopped"))
        if (signal?.aborted) abort()
        else signal?.addEventListener("abort", abort, { once: true })
      }),
  )
  const transport = new TelegramTransport(bot, store, logger, origin, channelImages)
  const secret = () => register.mock.calls.at(-1)?.[1]?.secret_token
  return { transport, bot, logger, handle, register, remove, poll, secret }
}

export const update = (id: number) => ({
  update_id: id,
  message: {
    message_id: id,
    from: { id: 42, is_bot: false, first_name: "Fixture" },
    chat: { id: 42, type: "private" as const, first_name: "Fixture" },
    date: 123,
    text: "Hello",
  },
})
