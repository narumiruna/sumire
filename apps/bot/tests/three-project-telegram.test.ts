import { Bot, Context, InputFile, type Transformer } from "grammy"
import type { InlineKeyboardMarkup, Update } from "grammy/types"
import { describe, expect, it, vi } from "vitest"
import { PNG } from "../../../packages/imagegen/tests/fixtures.js"
import type { Logger, SpanAttributes } from "../src/logging.js"
import { projectAttributes } from "../src/logging-attributes.js"
import {
  deliverThreeProjectPreview,
  registerThreeProjectCallbacks,
  threeProjectAdmission,
} from "../src/telegram/three-projects.js"
import { ApprovalError, type ThreeProjectStore } from "../src/three-projects/store.js"
import type { ProjectOwner } from "../src/three-projects/types.js"
import { createTelegramBotInfo } from "./helpers/telegram-bot-info.js"

const owner: ProjectOwner = { chatId: 7, userId: 7 }
const sourceId = 10
const previewId = 20
const buildId = "a".repeat(32)
const projectId = "b".repeat(32)
const confirmToken = "c".repeat(32)
const withdrawToken = "d".repeat(32)
const url = `https://${projectId}.showcase.test/`
const untrusted = "https://untrusted.test/private-project-name"
const botInfo = createTelegramBotInfo()
const user = { id: owner.userId, first_name: "Owner", is_bot: false }
const chat = { id: owner.chatId, type: "private", first_name: "Owner" } as const
const previewButton = { data: `three:confirm:${confirmToken}`, messageId: previewId }

function fixture() {
  const bot = new Bot("123:synthetic", { botInfo })
  const logs: SpanAttributes[] = []
  const spans: SpanAttributes[] = []
  const record = (_message: string, details: unknown) => logs.push(details as SpanAttributes)
  const logger: Logger = {
    debug: vi.fn(),
    info: vi.fn(record),
    warn: vi.fn(record),
    error: vi.fn(),
    async span(name, attributes, run) {
      const span = { ...attributes, "event.name": name }
      spans.push(span)
      return run({ setAttribute: (key, value) => Object.assign(span, { [key]: value }) })
    },
  }
  const current = vi.fn(() => true)
  const authorize = vi.fn<(owner: ProjectOwner) => void>()
  const methods: Array<{ method: string; payload: Record<string, unknown> }> = []
  const events: string[] = []
  const failures = new Set<string>()
  const onApi = vi.fn<(method: string) => void>()
  const commit = vi.fn()
  let publicationId: number | undefined
  let previewMessageId: number | undefined
  let messageId = 100
  let updateId = 0
  let published = false
  const store = {
    preview: vi.fn<ThreeProjectStore["preview"]>((_owner, id) => ({
      id,
      projectId,
      revision: 1,
      messageId: previewMessageId,
      desktop: PNG,
      mobile: PNG,
    })),
    bindPreview: vi.fn<ThreeProjectStore["bindPreview"]>((_owner, _id, id) => {
      events.push(`bindPreview:${id}`)
      previewMessageId = id
      return confirmToken
    }),
    confirm: vi.fn<ThreeProjectStore["confirm"]>((candidate, token, id, check) => {
      if (
        candidate.chatId !== owner.chatId ||
        candidate.userId !== owner.userId ||
        token !== confirmToken ||
        id !== previewId
      ) {
        throw new ApprovalError("Invalid confirmation")
      }
      check()
      if (!published) {
        commit()
        published = true
      }
      return { url, projectId, withdrawToken, boundMessageId: publicationId }
    }),
    bindPublication: vi.fn<ThreeProjectStore["bindPublication"]>(
      (_owner, _projectId, _token, id) => {
        events.push(`bindPublication:${id}`)
        publicationId = id
      },
    ),
    withdraw: vi.fn<ThreeProjectStore["withdraw"]>((candidate, token, id, check) => {
      if (
        candidate.chatId !== owner.chatId ||
        candidate.userId !== owner.userId ||
        token !== withdrawToken ||
        id !== publicationId
      ) {
        throw new ApprovalError("Invalid withdrawal")
      }
      check()
      published = false
      return { url }
    }),
  } satisfies Pick<
    ThreeProjectStore,
    "preview" | "bindPreview" | "confirm" | "bindPublication" | "withdraw"
  >
  registerThreeProjectCallbacks(bot, store, authorize, logger, "https://origin.example.test:8443")
  const transformer: Transformer = async (_previous, method, payload) => {
    methods.push({ method, payload })
    events.push(method)
    onApi(method)
    if (failures.has(method)) throw new Error(untrusted)
    return {
      ok: true,
      result: method.startsWith("send")
        ? { message_id: messageId++, from: botInfo, chat, date: 1 }
        : true,
    } as never
  }
  bot.api.config.use(transformer)
  const source = new Context(
    { update_id: 0, message: { message_id: sourceId, date: 1, from: user, chat, text: untrusted } },
    bot.api,
    botInfo,
  )
  const deliver = (context = source, mode?: "recovery") =>
    deliverThreeProjectPreview(
      context,
      store,
      owner,
      buildId,
      sourceId,
      current,
      authorize,
      logger,
      mode,
    )
  const click = (
    target = previewButton,
    override: {
      from?: typeof user
      author?: { id: number; is_bot: boolean; first_name: string }
      chat?: NonNullable<Context["chat"]>
      inline?: boolean
    } = {},
  ) => {
    const update: Update = {
      update_id: ++updateId,
      callback_query: {
        id: `query-${updateId}`,
        chat_instance: "test",
        from: override.from ?? user,
        data: target.data,
        ...(override.inline
          ? { inline_message_id: "untrusted" }
          : {
              message: {
                message_id: target.messageId,
                date: 1,
                from: override.author ?? botInfo,
                chat: override.chat ?? chat,
                caption: untrusted,
                text: untrusted,
              },
            }),
      },
    }
    return bot.handleUpdate(update)
  }
  const lastEdit = () => methods.findLast((entry) => entry.method === "editMessageReplyMarkup")
  const keyboard = () =>
    (lastEdit()?.payload.reply_markup as InlineKeyboardMarkup | undefined)?.inline_keyboard
  const button = () => {
    const item = keyboard()?.at(-1)?.[0]
    if (!item || !("callback_data" in item)) throw new Error("Missing button")
    expect(Buffer.byteLength(item.callback_data)).toBeLessThanOrEqual(64)
    return { data: item.callback_data, messageId: Number(lastEdit()?.payload.message_id) }
  }
  return {
    bot,
    store,
    authorize,
    current,
    deliver,
    click,
    button,
    keyboard,
    commit,
    methods,
    events,
    failures,
    onApi,
    logger,
    logs,
    spans,
  }
}

it("admits identified group members, not senders hidden behind a chat, bots, or channels", () => {
  const group = { id: -100, type: "supergroup", title: "Fixture" } as const
  const message = { message_id: 1, date: 1, chat: group, from: user, text: "Build" }
  const store = { boundProjectId: vi.fn() }
  const admit = (data: Parameters<typeof threeProjectAdmission>[0]) =>
    threeProjectAdmission(data, botInfo.id, store)
  expect(admit({ ...message, message_thread_id: 44 })).toEqual({
    userId: user.id,
    liveCanvas: true,
  })
  expect(admit({ ...message, is_topic_message: true, message_thread_id: 44 })).toEqual({
    userId: user.id,
    liveCanvas: true,
    topicId: 44,
  })
  expect(admit({ ...message, is_topic_message: true })).toBeUndefined()
  expect(admit({ ...message, sender_chat: group })).toBeUndefined()
  expect(admit({ ...message, from: botInfo })).toBeUndefined()
  expect(admit({ ...message, from: undefined })).toBeUndefined()
  expect(admit({ ...message, chat: { ...group, type: "channel" } })).toBeUndefined()
  expect(admit({ ...message, chat: { ...group, id: user.id } })).toBeUndefined()
  expect(store.boundProjectId).not.toHaveBeenCalled()
})

it("does not treat pasted links or foreign, hidden or cross-topic senders as canvas replies", () => {
  const group = { id: -100, type: "supergroup", title: "Forum", is_forum: true } as const
  const message = {
    message_id: 1,
    date: 1,
    chat: group,
    from: user,
    text: `https://example.test/three/${projectId}`,
    is_topic_message: true,
    message_thread_id: 10,
  } as const
  const reply = { ...message, message_id: 2, from: botInfo, reply_to_message: undefined }
  const store = { boundProjectId: vi.fn() }
  expect(threeProjectAdmission(message, botInfo.id, store)?.replyToBotMessageId).toBeUndefined()
  for (const invalid of [
    { ...reply, from: user },
    { ...reply, chat: { ...group, id: -101 } },
    { ...reply, message_thread_id: 11 },
    { ...reply, sender_chat: group },
  ])
    expect(
      threeProjectAdmission({ ...message, reply_to_message: invalid }, botInfo.id, store)
        ?.replyToBotMessageId,
    ).toBeUndefined()
  expect(store.boundProjectId).not.toHaveBeenCalled()
  expect(
    threeProjectAdmission({ ...message, reply_to_message: reply }, botInfo.id, store)
      ?.replyToBotMessageId,
  ).toBe(2)
})

describe("Telegram Three.js project preview", () => {
  it("sends two private local PNGs and a fixed disclosure before binding and attaching a button", async () => {
    const f = fixture()
    await expect(f.deliver()).resolves.toBe(102)
    expect(f.events).toEqual([
      "sendPhoto",
      "sendPhoto",
      "sendMessage",
      "bindPreview:102",
      "editMessageReplyMarkup",
    ])
    const [desktop, mobile, disclosure] = f.methods
    for (const [upload, name] of [
      [desktop, "desktop.png"],
      [mobile, "mobile.png"],
    ] as const) {
      expect(upload?.payload).toMatchObject({
        chat_id: owner.chatId,
        protect_content: true,
        reply_parameters: { message_id: sourceId, allow_sending_without_reply: true },
      })
      expect(upload?.payload).not.toHaveProperty("reply_markup")
      const file = upload?.payload.photo as InputFile
      expect(file).toBeInstanceOf(InputFile)
      expect(file.filename).toBe(name)
      expect(await file.toRaw()).toEqual(PNG)
    }
    expect(disclosure?.payload).toMatchObject({
      chat_id: owner.chatId,
      protect_content: true,
      text: expect.stringContaining("作品與所有隨包提供的素材都會公開"),
      link_preview_options: { is_disabled: true },
    })
    expect(disclosure?.payload).not.toHaveProperty("reply_markup")
    expect(disclosure?.payload.text).not.toContain(untrusted)
    expect(desktop?.payload.caption).toBe("桌面預覽")
    expect(mobile?.payload.caption).toBe("手機預覽")
    expect(f.store.bindPreview).toHaveBeenCalledExactlyOnceWith(owner, buildId, 102, [100, 101])
    expect(f.keyboard()).toEqual([[{ text: "發布此版本", callback_data: previewButton.data }]])
    expect(f.button()).toEqual({ data: previewButton.data, messageId: 102 })
    expect(
      f.logs.map((log) => [
        log["three.step"],
        log["operation.outcome"],
        log["three.viewport"],
        log["delivery.message_id"],
      ]),
    ).toEqual([
      ["preview", "completed", undefined, undefined],
      ["validate_preview", "completed", undefined, undefined],
      ["screenshot", "delivered", "desktop", 100],
      ["screenshot", "delivered", "mobile", 101],
      ["disclosure", "delivered", undefined, 102],
      ["bind_preview", "completed", undefined, 102],
      ["confirm_button", "waiting_approval", undefined, 102],
    ])
    for (const log of f.logs) {
      expect(log).toMatchObject({
        "event.name": "three.project.delivery",
        "three.mode": "preview",
        "telegram.message_id": sourceId,
        "three.duration_ms": expect.any(Number),
      })
      expect(log["three.duration_ms"]).toBeGreaterThanOrEqual(0)
      expect(projectAttributes(log)).toEqual(log)
    }
    expect(f.spans).toEqual(f.logs)
  })

  it("reuses the exact bound disclosure following a failed or already-applied edit", async () => {
    const f = fixture()
    f.failures.add("editMessageReplyMarkup")
    await expect(f.deliver()).rejects.toThrow()
    f.failures.clear()
    f.events.length = 0
    f.bot.api.config.use(async (previous, method, payload, signal) => {
      await previous(method, payload, signal)
      expect(method).toBe("editMessageReplyMarkup")
      return { ok: false, error_code: 400, description: "Bad Request: message is not modified" }
    })
    expect(f.logs.at(-1)).toMatchObject({
      "three.step": "confirm_button",
      "operation.outcome": "error",
      "delivery.message_id": 102,
    })
    f.logs.length = 0
    await expect(f.deliver(undefined, "recovery")).resolves.toBe(102)
    expect(f.logs).toMatchObject([
      { "three.mode": "recovery", "operation.outcome": "reused", "delivery.message_id": 102 },
      { "three.step": "bind_preview" },
      { "three.step": "confirm_button", "operation.outcome": "waiting_approval" },
    ])
    expect(f.events).toEqual(["bindPreview:102", "editMessageReplyMarkup"])
    expect(f.button()).toEqual({ data: previewButton.data, messageId: 102 })
  })

  it("does not attach markup after a binding failure or an oversized token", async () => {
    const f = fixture()
    f.store.bindPreview.mockImplementationOnce(() => {
      throw new Error("Binding failure")
    })
    f.store.bindPreview.mockReturnValueOnce("x".repeat(64))
    await expect(f.deliver()).rejects.toThrow("Binding failure")
    expect(f.logs.at(-1)).toMatchObject({
      "three.step": "bind_preview",
      "operation.outcome": "error",
    })
    await expect(f.deliver()).rejects.toThrow("Invalid Three.js project callback data")
    expect(f.methods.map(({ method }) => method)).toEqual([
      "sendPhoto",
      "sendPhoto",
      "sendMessage",
      "sendPhoto",
      "sendPhoto",
      "sendMessage",
    ])
  })

  it("fails closed if a screenshot upload is ambiguous", async () => {
    const f = fixture()
    f.failures.add("sendPhoto")
    await expect(f.deliver()).rejects.toThrow()
    expect(f.events).toEqual(["sendPhoto"])
    expect(f.store.bindPreview).not.toHaveBeenCalled()
    expect(f.logs.at(-1)).toMatchObject({
      "three.step": "screenshot",
      "three.viewport": "desktop",
      "operation.outcome": "error",
    })
  })

  it("reports a failed mobile upload separately from the successful desktop receipt", async () => {
    const f = fixture()
    f.onApi
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error(untrusted)
      })
    await expect(f.deliver()).rejects.toThrow()
    expect(f.logs.slice(-2)).toMatchObject([
      { "three.viewport": "desktop", "operation.outcome": "delivered", "delivery.message_id": 100 },
      {
        "three.viewport": "mobile",
        "operation.outcome": "error",
        "three.reason": "screenshot_failed",
      },
    ])
    expect(f.logger.warn).toHaveBeenCalledOnce()
    expect(f.spans.at(-1)).toMatchObject({ "operation.outcome": "error", "logfire.level_num": 17 })
    expect(JSON.stringify([f.logs, f.spans])).not.toContain(untrusted)
  })

  it("keeps cancellation distinct from transport failure during recovery", async () => {
    const f = fixture()
    const aborted = new DOMException(untrusted, "AbortError")
    f.store.preview.mockImplementationOnce(() => {
      throw aborted
    })
    await expect(f.deliver(undefined, "recovery")).rejects.toBe(aborted)
    expect(f.logs).toMatchObject([
      { "three.mode": "recovery", "three.step": "preview", "operation.outcome": "cancelled" },
    ])
    expect(f.spans).toEqual(f.logs)
    expect(f.logger.warn).not.toHaveBeenCalled()
    expect(f.events).toEqual([])
  })

  it("does not read or deliver the private images for a different sender or chat", async () => {
    const f = fixture()
    for (const message of [
      { from: user, chat: { ...chat, id: 8 } },
      { from: { ...user, id: 8 }, chat },
    ]) {
      const foreign = new Context(
        { update_id: 0, message: { message_id: sourceId, date: 1, ...message } },
        f.bot.api,
        botInfo,
      )
      await expect(f.deliver(foreign)).rejects.toThrow(
        "requires the owner's original chat and topic",
      )
    }
    expect(f.store.preview).not.toHaveBeenCalled()
    expect(f.events).toEqual([])
    expect(f.logs.at(-1)).toMatchObject({
      "operation.outcome": "rejected",
      "three.reason": "owner_mismatch",
    })
  })

  it("skips a removed preview but throws on revocation or staleness", async () => {
    const f = fixture()
    f.store.preview.mockReturnValueOnce(undefined)
    await expect(f.deliver()).resolves.toBeUndefined()
    f.authorize.mockImplementationOnce(() => {
      throw new Error("Revoked")
    })
    await expect(f.deliver()).rejects.toThrow("Revoked")
    f.onApi.mockImplementation(() => f.current.mockReturnValue(false))
    await expect(f.deliver()).rejects.toThrow("no longer current")
    expect(f.events).toEqual(["sendPhoto"])
    expect(f.store.bindPreview).not.toHaveBeenCalled()
    expect(f.logs.filter((log) => log["operation.outcome"] !== "completed")).toMatchObject([
      { "operation.outcome": "rejected", "three.reason": "preview_unavailable" },
      { "operation.outcome": "rejected", "three.reason": "permission_denied" },
      { "operation.outcome": "delivered", "three.viewport": "desktop" },
      { "operation.outcome": "cancelled", "three.viewport": "mobile" },
    ])
    expect(f.logger.warn).not.toHaveBeenCalled()
  })
})

describe("Telegram Three.js project callbacks", () => {
  it("rejects channel, inline, foreign sender, non-owner, bot, and oversized callback updates before reaching the store", async () => {
    const f = fixture()
    await f.click(previewButton, { chat: { id: -100, type: "channel", title: "Channel" } })
    await f.click(previewButton, { inline: true })
    await f.click(previewButton, { author: { ...botInfo, id: botInfo.id + 1 } })
    await f.click(previewButton, { from: { ...user, id: owner.userId + 1 } })
    await f.click(previewButton, { from: { ...user, is_bot: true } })
    await f.click({ ...previewButton, data: `three:confirm:${"x".repeat(64)}` })
    expect(f.store.confirm).not.toHaveBeenCalled()
    expect(f.authorize).not.toHaveBeenCalled()
    expect(f.methods).toHaveLength(6)
    expect(f.logs.filter((log) => log["three.reason"] === "invalid_callback")).toHaveLength(6)
    expect(
      f.methods.every(
        ({ method, payload }) => method === "answerCallbackQuery" && payload.show_alert,
      ),
    ).toBe(true)
  })

  it("delegates exact owner and message binding to the store and rechecks approval at commit", async () => {
    const f = fixture()
    await f.click({ ...previewButton, messageId: previewId + 1 })
    await f.click(previewButton, { from: { ...user, id: 8 }, chat: { ...chat, id: 8 } })
    expect(f.store.confirm).toHaveBeenNthCalledWith(
      1,
      owner,
      confirmToken,
      previewId + 1,
      expect.any(Function),
    )
    expect(f.store.confirm).toHaveBeenNthCalledWith(
      2,
      { userId: 8, chatId: 8 },
      confirmToken,
      previewId,
      expect.any(Function),
    )
    f.authorize.mockImplementationOnce(() => {
      throw new Error("Revoked before store entry")
    })
    await f.click()
    expect(f.store.confirm).toHaveBeenCalledTimes(2)
    f.authorize
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error("Revoked at commit")
      })
    await f.click()
    expect(f.store.confirm).toHaveBeenCalledTimes(3)
    expect(f.commit).not.toHaveBeenCalled()
    expect(f.methods.every(({ method }) => method === "answerCallbackQuery")).toBe(true)
    expect(
      f.logs
        .filter((log) => log["operation.outcome"] === "rejected")
        .map((log) => log["three.reason"]),
    ).toEqual([
      "approval_unavailable",
      "approval_unavailable",
      "permission_denied",
      "permission_denied",
    ])
    expect(f.logger.warn).not.toHaveBeenCalled()
  })

  it("reports a failed store confirmation without claiming publication or leaking error metadata", async () => {
    const f = fixture()
    f.store.confirm.mockImplementationOnce(() => {
      throw Object.assign(new Error(untrusted), { name: confirmToken, code: withdrawToken })
    })
    await f.click()
    expect(f.logs).toMatchObject([
      {
        "three.step": "confirm",
        "three.reason": "confirmation_failed",
        "operation.outcome": "error",
      },
      { "three.step": "callback_answer", "operation.outcome": "delivered" },
    ])
    expect(f.spans[0]).toMatchObject({ "three.step": "confirm", "operation.outcome": "error" })
    expect(f.logger.warn).toHaveBeenCalledOnce()
    expect(f.commit).not.toHaveBeenCalled()
    const diagnostics = JSON.stringify([f.logs, f.spans])
    for (const value of [untrusted, confirmToken, withdrawToken])
      expect(diagnostics).not.toContain(value)
  })

  it("replays a stored confirmation after receipt delivery fails, then binds the withdrawal button to the receipt", async () => {
    const f = fixture()
    f.failures.add("sendMessage")
    await f.click()
    expect(f.commit).toHaveBeenCalledTimes(1)
    expect(f.store.bindPublication).not.toHaveBeenCalled()
    expect(f.logs).toMatchObject([
      {
        "three.step": "confirm",
        "operation.outcome": "published",
        "telegram.message_id": previewId,
      },
      {
        "three.step": "publication_notice",
        "operation.outcome": "error",
        "three.reason": "published_notification_failed",
      },
      { "three.step": "callback_answer", "operation.outcome": "delivered" },
    ])
    expect(f.logger.warn).toHaveBeenCalledOnce()
    expect(f.spans[1]).toMatchObject({
      "three.step": "publication_notice",
      "operation.outcome": "error",
    })
    f.failures.clear()
    f.events.length = 0
    await f.click()
    expect(f.commit).toHaveBeenCalledTimes(1)
    expect(f.events).toEqual([
      "sendMessage",
      "bindPublication:100",
      "editMessageReplyMarkup",
      "answerCallbackQuery",
    ])
    const notice = f.methods.findLast(({ method }) => method === "sendMessage")?.payload
    expect(notice).toMatchObject({
      chat_id: owner.chatId,
      text: `作品已發布：\n${url}`,
      link_preview_options: { is_disabled: true },
    })
    expect(notice).not.toHaveProperty("reply_markup")
    expect(f.store.bindPublication).toHaveBeenCalledExactlyOnceWith(
      owner,
      projectId,
      withdrawToken,
      100,
    )
    expect(f.keyboard()).toEqual([
      [
        { text: "開啟", url },
        { text: "下載", url: `${url}download` },
      ],
      [{ text: "撤下作品", callback_data: `three:withdraw:${withdrawToken}` }],
    ])
    expect(f.button()).toEqual({ data: `three:withdraw:${withdrawToken}`, messageId: 100 })
    expect(JSON.stringify(f.methods)).not.toContain(untrusted)
    expect(f.logs.slice(3)).toMatchObject([
      { "three.step": "confirm", "operation.outcome": "published" },
      {
        "three.step": "publication_notice",
        "operation.outcome": "delivered",
        "delivery.message_id": 100,
      },
      { "three.step": "bind_publication", "operation.outcome": "completed" },
      { "three.step": "withdraw_button", "operation.outcome": "delivered" },
      { "three.step": "callback_answer", "operation.outcome": "delivered" },
    ])
    for (const record of f.logs) {
      expect(record).toMatchObject({
        "telegram.message_id": previewId,
        "three.mode": "confirm",
        "three.duration_ms": expect.any(Number),
      })
      expect(record).not.toHaveProperty("telegram.chat_id")
      expect(record).not.toHaveProperty("pi.tool_call_id")
      expect(projectAttributes(record)).toEqual(record)
    }
    const diagnostics = JSON.stringify([f.logs, f.spans])
    for (const value of [untrusted, url, projectId, buildId, confirmToken, withdrawToken])
      expect(diagnostics).not.toContain(value)
  })

  it("uses only the original canvas URL including the configured port for legacy confirmations", async () => {
    const f = fixture()
    const canvasId = "e".repeat(32)
    f.store.confirm.mockReturnValueOnce({
      url,
      projectId,
      canvasId,
      withdrawToken,
      boundMessageId: undefined,
    })
    await f.click()
    const notice = f.methods.find(({ method }) => method === "sendMessage")
    const canvasUrl = `https://origin.example.test:8443/three/${canvasId}`
    expect(notice?.payload.text).toContain(canvasUrl)
    expect(f.keyboard()?.[0]).toEqual([
      { text: "開啟", url: canvasUrl },
      { text: "下載", url: `${canvasUrl}/download` },
    ])
    expect(JSON.stringify(f.methods)).not.toContain(url)
    expect(f.button().data).toBe(`three:withdraw:${withdrawToken}`)
  })

  it("keeps a failed acknowledgement separate from a rejected callback", async () => {
    const f = fixture()
    f.failures.add("answerCallbackQuery")
    f.authorize.mockImplementationOnce(() => {
      throw new Error(untrusted)
    })
    await f.click()
    expect(f.logs).toMatchObject([
      {
        "three.step": "confirm",
        "operation.outcome": "rejected",
        "three.reason": "permission_denied",
      },
      {
        "three.step": "callback_answer",
        "operation.outcome": "error",
        "three.reason": "acknowledgement_failed",
      },
    ])
    expect(f.logger.warn).toHaveBeenCalledOnce()
    expect(f.commit).not.toHaveBeenCalled()
  })

  it("does not attach a withdrawal button when receipt binding fails", async () => {
    const f = fixture()
    f.store.bindPublication.mockImplementationOnce(() => {
      throw new Error("Binding failure")
    })
    await f.click()
    expect(f.events).toEqual(["sendMessage", "answerCallbackQuery"])
    expect(f.logs.at(-2)).toMatchObject({
      "three.step": "bind_publication",
      "operation.outcome": "error",
      "delivery.message_id": 100,
    })
    expect(f.methods[0]?.payload).not.toHaveProperty("reply_markup")
    await f.click()
    expect(f.commit).toHaveBeenCalledTimes(1)
    expect(f.button().messageId).toBe(101)
  })

  it("edits only the bound receipt when withdrawal markup fails and confirmation is replayed", async () => {
    const f = fixture()
    f.failures.add("editMessageReplyMarkup")
    await f.click()
    f.failures.clear()
    f.events.length = 0
    await f.click()
    expect(f.commit).toHaveBeenCalledTimes(1)
    expect(f.store.bindPublication).toHaveBeenCalledTimes(1)
    expect(f.events).toEqual(["editMessageReplyMarkup", "answerCallbackQuery"])
    expect(f.button().messageId).toBe(100)
    expect(f.logs.at(-3)).toMatchObject({
      "three.step": "publication_notice",
      "operation.outcome": "reused",
      "delivery.message_id": 100,
    })
  })

  it("distinguishes withdrawal from a failed notice and tolerates a broken logger", async () => {
    const f = fixture()
    f.logger.span = async () => {
      throw new Error(untrusted)
    }
    vi.mocked(f.logger.info).mockImplementationOnce(() => {
      throw new Error(untrusted)
    })
    await f.click()
    f.failures.add("editMessageText")
    await f.click(f.button())
    expect(f.commit).toHaveBeenCalledOnce()
    expect(f.logs.slice(-3)).toMatchObject([
      { "three.step": "withdraw", "operation.outcome": "withdrawn" },
      {
        "three.step": "withdrawal_notice",
        "operation.outcome": "error",
        "three.reason": "withdrawn_notification_failed",
      },
      { "three.step": "callback_answer", "operation.outcome": "delivered" },
    ])
  })

  it("checks current access and the exact receipt message before withdrawing", async () => {
    const f = fixture()
    await f.click()
    const target = f.button()
    await f.click({ ...target, messageId: previewId })
    f.authorize.mockImplementationOnce(() => {
      throw new Error("Revoked")
    })
    await f.click(target)
    expect(f.methods.some(({ method }) => method === "editMessageText")).toBe(false)
    await f.click(target)
    expect(f.logs.slice(-3)).toMatchObject([
      {
        "three.step": "withdraw",
        "operation.outcome": "withdrawn",
        "telegram.message_id": target.messageId,
      },
      { "three.step": "withdrawal_notice", "operation.outcome": "delivered" },
      { "three.step": "callback_answer", "operation.outcome": "delivered" },
    ])
    expect(f.store.withdraw).toHaveBeenCalledTimes(2)
    expect(f.store.withdraw).toHaveBeenLastCalledWith(
      owner,
      withdrawToken,
      target.messageId,
      expect.any(Function),
    )
    expect(f.methods.find(({ method }) => method === "editMessageText")?.payload).toMatchObject({
      chat_id: owner.chatId,
      message_id: target.messageId,
      text: expect.stringContaining("作品已撤下"),
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: [] },
    })
  })
})
