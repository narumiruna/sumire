import type { Policy } from "@narumitw/sumire-policy"
import { afterEach, expect, it, vi } from "vitest"
import { createPolicyApplier } from "../src/admin/application.js"
import type { ChatSessionRegistry } from "../src/agent/session-registry.js"
import { loadSettings } from "../src/config/settings.js"
import { createTelegramAgentBot } from "../src/telegram/bot.js"
import { approvedStore } from "./helpers/admin-store.js"
import { createTelegramBotInfo } from "./helpers/telegram-bot-info.js"

vi.mock("../src/telegram/polling.js", () => ({
  runTelegramPolling: () => ({ task: async () => {}, stop: async () => {} }),
}))

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const stop of cleanup.splice(0)) await stop()
})

async function setup(vmBackend: "native" | "qemu" = "native") {
  const store = approvedStore([7])
  const sessions = {
    submit: vi.fn(),
    appendPassiveContext: vi.fn(),
    invalidatePolicies: vi.fn(async () => {}),
  }
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const telegram = createTelegramAgentBot(
    { ...loadSettings({ BOT_ADMIN_ID: "7", BOT_TOKEN: "fixture" }), vmBackend },
    sessions as unknown as ChatSessionRegistry,
    logger,
    { control: store, botInfo: createTelegramBotInfo() },
  )
  cleanup.push(telegram.stop)
  const apply = createPolicyApplier(
    store,
    sessions,
    { validate: async () => {}, install: vi.fn() },
    telegram.syncCommands,
  )
  const save = (change: Partial<Policy>) => {
    const { policy, revision } = store.snapshot()
    store.save({ ...policy, ...change }, revision, "7")
    return apply()
  }
  const menus: { scope: string | number; ids: string[] }[] = []
  const beforeUpdate = vi.fn(async () => {})
  const replies: string[] = []
  telegram.bot.api.config.use(async (_previous, method, payload) => {
    if (method === "setMyCommands" || method === "deleteMyCommands") {
      const { commands, scope } = payload as {
        commands?: { command: string }[]
        scope?: { chat_id: number }
      }
      menus.push({
        scope: scope?.chat_id ?? "default",
        ids: method === "deleteMyCommands" ? [] : (commands?.map((item) => item.command) ?? []),
      })
      await beforeUpdate()
    } else if (method === "sendRichMessage") replies.push(method)
    return { ok: true, result: true } as never
  })
  await save({ slashCommands: { paused: false, enabled: ["id", "admin", "bash"] } })
  expect(menus).toEqual([])
  await telegram.start()
  return { telegram, store, sessions, menus, replies, save, apply, beforeUpdate, logger }
}

it.each(["native", "qemu"] as const)(
  "refreshes both menu scopes on %s, including pause and empty selection",
  async (backend) => {
    const { store, telegram, menus, save } = await setup(backend)
    const clear = vi.spyOn(telegram.bot.api, "deleteMyCommands")
    const original = store.snapshot().policy.slashCommands
    expect(menus).toEqual([
      { scope: "default", ids: ["id"] },
      { scope: 7, ids: ["id", "admin"] },
    ])
    await save({ tools: ["native_bash"] })
    const ids = backend === "native" ? ["bash", "id"] : ["id"]
    const granted = [
      { scope: "default", ids },
      { scope: 7, ids: [...ids, "admin"] },
    ]
    await vi.waitFor(() => expect(menus.slice(2)).toEqual(granted))
    await save({ slashCommands: { ...original, paused: true } })
    const cleared = [
      { scope: "default", ids: [] },
      { scope: 7, ids: [] },
    ]
    await vi.waitFor(() => expect(menus.slice(4)).toEqual(cleared))
    expect(clear).toHaveBeenCalledTimes(2)
    expect(store.snapshot().policy.slashCommands.enabled).toEqual(original.enabled)
    await save({ slashCommands: original })
    await vi.waitFor(() => expect(menus.slice(6)).toEqual(granted))
    await save({ slashCommands: { paused: false, enabled: [] } })
    await vi.waitFor(() => expect(menus.slice(8)).toEqual(cleared))
    expect(clear).toHaveBeenCalledTimes(4)
  },
)

it("enforces saved restrictions while Telegram still has the old menu and coalesces rapid saves", async () => {
  const { telegram, sessions, store, menus, save, replies, beforeUpdate } = await setup()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  beforeUpdate.mockImplementationOnce(() => gate)
  const sendId = () =>
    telegram.bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1,
        chat: { type: "private", id: 7, first_name: "Owner" },
        from: { id: 7, first_name: "Owner", is_bot: false },
        text: "/id",
        entities: [{ offset: 0, type: "bot_command", length: 3 }],
      },
    })
  try {
    await sendId()
    expect(replies).toHaveLength(1)
    await save({ slashCommands: { paused: true, enabled: ["id"] } })
    await vi.waitFor(() => expect(menus).toHaveLength(3))
    expect(store.snapshot().status).toBe("applied")
    await sendId()
    expect(replies).toHaveLength(1)
    expect(sessions.submit).not.toHaveBeenCalled()
    expect(sessions.appendPassiveContext).not.toHaveBeenCalled()
    await save({ slashCommands: { paused: false, enabled: ["t"] } })
    await save({ slashCommands: { paused: false, enabled: ["admin", "help"] } })
    expect(menus).toHaveLength(3)
  } finally {
    release()
  }
  await vi.waitFor(() =>
    expect(menus.slice(2)).toEqual([
      { scope: "default", ids: [] },
      { scope: 7, ids: [] },
      { scope: "default", ids: ["help"] },
      { scope: 7, ids: ["help", "admin"] },
    ]),
  )
})

it.each(["default", "admin"])(
  "isolates a failed %s scope, redacts errors and retries on reapply",
  async (scope) => {
    const { menus, save, apply, beforeUpdate, store, logger } = await setup()
    if (scope === "admin") beforeUpdate.mockResolvedValueOnce(undefined)
    beforeUpdate.mockRejectedValueOnce(new Error("private diagnostic"))
    await save({ slashCommands: { paused: false, enabled: ["admin"] } })
    const expected = [
      { scope: "default", ids: [] },
      { scope: 7, ids: ["admin"] },
    ]
    await vi.waitFor(() =>
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        "Could not register Telegram command menu",
        { "telegram.scope": scope },
      ),
    )
    expect(menus.slice(2)).toEqual(expected)
    expect(store.snapshot().status).toBe("applied")
    await apply()
    await vi.waitFor(() => expect(menus.slice(4)).toEqual(expected))
    expect(logger.warn).toHaveBeenCalledOnce()
  },
)
