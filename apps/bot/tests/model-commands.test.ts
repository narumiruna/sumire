import type { InlineKeyboardMarkup, Update } from "grammy/types"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ChatSessionRegistry } from "../src/agent/session-registry.js"
import { loadSettings } from "../src/config/settings.js"
import { createTelegramAgentBot } from "../src/telegram/bot.js"
import { runTelegramPolling } from "../src/telegram/polling.js"
import { approvedStore } from "./helpers/admin-store.js"
import { createTelegramBotInfo } from "./helpers/telegram-bot-info.js"
import { telegramPayloadText } from "./helpers/telegram-payload.js"

vi.mock("../src/telegram/polling.js", () => ({
  runTelegramPolling: vi.fn(() => ({ task: async () => {}, stop: async () => {} })),
}))

const botInfo = createTelegramBotInfo()
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }

function command(text: string, userId = 7, groupId?: number): Update {
  return {
    update_id: 1,
    message: {
      message_id: 1,
      date: 1_700_000_000,
      chat:
        groupId === undefined
          ? { id: userId, type: "private", first_name: "Alice" }
          : { id: groupId, type: "supergroup", title: "Group" },
      from: { id: userId, is_bot: false, first_name: "Alice" },
      text,
      entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0]?.length ?? 0 }],
    },
  }
}

function callback(
  data: string,
  userId = 7,
  groupId?: number,
  snapshot: { messageId?: number; text?: string; replyMarkup?: InlineKeyboardMarkup } = {},
): Update {
  return {
    update_id: 2,
    callback_query: {
      id: "callback-id",
      from: { id: userId, is_bot: false, first_name: "Alice" },
      chat_instance: "test-chat",
      data,
      message: {
        message_id: snapshot.messageId ?? 100,
        date: 1_700_000_000,
        chat:
          groupId === undefined
            ? { id: userId, type: "private", first_name: "Alice" }
            : { id: groupId, type: "supergroup", title: "Group" },
        from: botInfo,
        text: snapshot.text ?? "Model picker",
        reply_markup: snapshot.replyMarkup,
      },
    },
  }
}

function setup(vmBackend: "native" | "qemu" = "qemu") {
  const sessions = {
    submit: vi.fn(),
  }
  const control = approvedStore([7, -100])
  const telegram = createTelegramAgentBot(
    loadSettings({ BOT_ADMIN_ID: "7", BOT_TOKEN: "test-token", BOT_VM_BACKEND: vmBackend }),
    sessions as unknown as ChatSessionRegistry,
    logger,
    { control, botInfo },
  )
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = []
  telegram.bot.api.config.use(async (_previous, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> })
    return { ok: true, result: true } as never
  })
  return { ...telegram, sessions, calls, control }
}

beforeEach(() => vi.clearAllMocks())

describe("Retired Telegram settings controls", () => {
  it.each(["model:page:1", "model:select:abcdefghijklmnopqrstuv", "thinking:select:high"])(
    "ignores stale callbacks: %s",
    async (data) => {
      const { bot, sessions, calls } = setup()
      await bot.handleUpdate(callback(data))
      expect(sessions.submit).not.toHaveBeenCalled()
      expect(calls).toHaveLength(0)
    },
  )

  it("does not advertise retired settings commands in help", async () => {
    const { bot, calls } = setup()
    await bot.handleUpdate(command("/help"))
    for (const removed of ["/model", "/provider", "/login", "/thinking"]) {
      expect(telegramPayloadText(calls[0]?.payload)).not.toContain(removed)
    }
    expect(telegramPayloadText(calls[0]?.payload)).toContain("/reset")
  })

  it("registers only supported commands before polling", async () => {
    const { start, stop, calls } = setup()
    await start()
    expect(calls[0]).toMatchObject({
      method: "setMyCommands",
      payload: {
        commands: expect.arrayContaining([
          { command: "help", description: expect.any(String) },
          { command: "reset", description: expect.any(String) },
        ]),
      },
    })
    for (const command of ["model", "provider", "login", "thinking"]) {
      expect(calls[0]?.payload.commands).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ command })]),
      )
    }
    expect(runTelegramPolling).toHaveBeenCalledOnce()
    await stop()
  })

  it.each([
    ["native", true, true],
    ["native", false, false],
    ["qemu", true, false],
    ["qemu", false, false],
  ] as const)(
    "advertises /bash on %s with native_bash=%s: %s",
    async (backend, granted, visible) => {
      const { bot, start, stop, calls, control } = setup(backend)
      if (granted) control.registerTools(["native_bash"])
      await bot.handleUpdate(command("/help"))
      expect(telegramPayloadText(calls[0]?.payload)?.includes("/bash 指令")).toBe(visible)
      await start()
      const menus = calls.slice(1, 3)
      expect(menus.map((call) => call.method)).toEqual(["setMyCommands", "setMyCommands"])
      for (const call of menus) {
        const commands = call.payload.commands as { command: string }[]
        expect(commands.some(({ command }) => command === "bash")).toBe(visible)
      }
      await stop()
    },
  )

  it("keeps polling if menu registration fails", async () => {
    const { bot, start, stop } = setup()
    vi.spyOn(bot.api, "setMyCommands").mockRejectedValueOnce(new Error("Telegram unavailable"))
    await start()
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      "Could not register Telegram command menu",
      { "telegram.scope": "default" },
    )
    expect(runTelegramPolling).toHaveBeenCalledOnce()
    await stop()
  })
})
