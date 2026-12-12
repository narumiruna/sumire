import { once } from "node:events"
import { request } from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { crc32, deflateSync } from "node:zlib"
import { createThreeProjectDisplay } from "@narumitw/sumire-three-projects/display"
import { threeProjectLimits } from "@narumitw/sumire-three-projects/types"
import type { Transformer } from "grammy"
import type { InlineKeyboardMarkup, Update, User } from "grammy/types"
import { afterEach, expect, it, vi } from "vitest"
import { McpAdmin } from "../src/admin/mcp.js"
import { ChatSessionRegistry } from "../src/agent/session-registry.js"
import { loadSettings, sumireOriginSchema } from "../src/config/settings.js"
import { createTelegramAgentBot } from "../src/telegram/bot.js"
import { createTelegramDelivery } from "../src/telegram/delivery.js"
import { recoverTelegramResponses } from "../src/telegram/recovery.js"
import { assertThreeProjectAccess } from "../src/three-projects/access.js"
import { ThreeProjectStore } from "../src/three-projects/store.js"
import { threeProjectToolName } from "../src/three-projects/types.js"
import { TestAdminStore } from "./helpers/admin-store.js"
import { createPiFixture } from "./helpers/pi-fixture.js"
import { createTestSessionFactory } from "./helpers/session-factory.js"
import { createTelegramBotInfo } from "./helpers/telegram-bot-info.js"
import { telegramPayloadText } from "./helpers/telegram-payload.js"

const privateChat = { id: 123, type: "private", first_name: "Creator" } as const
const user = { id: privateChat.id, is_bot: false, first_name: "Creator" } as const
const group = { id: -100, type: "group", title: "Group" } as const
const forum = { id: -101, type: "supergroup", title: "Forum", is_forum: true } as const
const other = { ...user, id: 456 }
const botInfo = createTelegramBotInfo()
const SUMIRE_ORIGIN = "https://sumire.example.test:8443"
const close: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const stop of close.splice(0).reverse()) await stop()
})

function image({ width, height }: { width: number; height: number }) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  const chunk = (name: string, body: Buffer) => {
    const bytes = Buffer.alloc(body.length + 12)
    bytes.writeUInt32BE(body.length)
    bytes.write(name, 4)
    body.copy(bytes, 8)
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
    return bytes
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

async function setup(chat: typeof privateChat | typeof group | typeof forum, topicId?: number) {
  const owner = { userId: user.id, chatId: chat.id, topicId }
  const topic = (id = topicId) => (id ? { is_topic_message: true, message_thread_id: id } : {})
  const { admin, threeProjectsBaseDomain } = loadSettings({ BOT_ADMIN_ID: "7", SUMIRE_ORIGIN })
  const displayOrigin = sumireOriginSchema.parse(SUMIRE_ORIGIN)
  if (!threeProjectsBaseDomain || !displayOrigin) throw new Error("Missing project domain")
  const pi = await createPiFixture({ admin, threeProjectsBaseDomain })
  close.push(pi.cleanup)
  const control = new TestAdminStore(
    path.join(pi.root, "projects-admin.sqlite"),
    new Set([chat.id]),
    7,
  )
  close.push(() => control.close())
  const policy = control.snapshot().policy
  policy.tools = [threeProjectToolName]
  policy.models = ["openai/gpt-6.1-sol"]
  policy.model = "openai/gpt-6.1-sol"
  control.save(policy, 1, "7")
  control.applied(2, true)
  const publicPath = path.join(pi.root, "public-projects")
  const store = new ThreeProjectStore({
    database: path.join(pi.root, "projects.sqlite"),
    drafts: path.join(pi.root, "projects-drafts"),
    publicPath,
    baseDomain: threeProjectsBaseDomain,
  })
  close.push(() => store.close())
  const display = createThreeProjectDisplay({ publicPath, baseDomain: displayOrigin.baseDomain })
  display.listen(0, "127.0.0.1")
  await once(display, "listening")
  close.push(
    () =>
      new Promise<void>((resolve, reject) =>
        display.close((error) => (error ? reject(error) : resolve())),
      ),
  )
  const get = (hostname: string, resource: string) =>
    new Promise<{ status: number; body: string; redirect?: string }>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: (display.address() as AddressInfo).port,
          path: resource,
          headers: { host: hostname },
        },
        (response) => {
          const chunks: Buffer[] = []
          response.on("data", (bytes) => chunks.push(Buffer.from(bytes)))
          response.on("error", reject)
          response.on("end", () =>
            resolve({
              status: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString(),
              redirect: response.headers.location,
            }),
          )
        },
      )
      req.on("error", reject)
      req.end()
    })
  const images = {
    desktop: image(threeProjectLimits.desktop),
    mobile: image(threeProjectLimits.mobile),
    browserVersion: "offline fixture",
  }
  const source = { text: "original" }
  const worker = {
    build: vi.fn(async () => ({
      ...images,
      files: [
        {
          path: "index.html",
          bytes: Buffer.from("<!doctype html><script type=module src='./view.js'></script>"),
        },
        { path: "view.js", bytes: Buffer.from(`console.log('${source.text}')`) },
      ],
    })),
    preview: vi.fn(async () => images),
  }
  const mcp = new McpAdmin(control, pi.settings.botWorkdir)
  close.push(() => mcp.close())
  const factory = await createTestSessionFactory(
    pi.settings,
    pi.logger,
    undefined,
    pi.modelRuntime,
    { store: control, mcp, projects: { store, worker } },
  )
  const createRegistry = () =>
    new ChatSessionRegistry(factory.create, pi.settings.botSessionLogDir, pi.logger, {
      control,
      replyTreeEnabled: true,
    })
  const registry = createRegistry()
  close.push(() => registry.dispose())
  const telegram = createTelegramAgentBot(
    { ...pi.settings, botToken: "offline-test-token" },
    registry,
    pi.logger,
    { control, botInfo, projectStore: store },
  )
  const buttons: Array<{ data: string; id: number }> = []
  let id = 500
  let sequence = 0
  const messages: Array<{ method: string; text: string; id: number; topic: unknown }> = []
  const receipt = { fail: false, text: "" }
  const transport: Transformer = async (_previous, method, payload) => {
    const data = payload as Record<string, unknown>
    const messageId = typeof data.message_id === "number" ? data.message_id : id++
    const text = telegramPayloadText(payload) ?? ""
    messages.push({ method, text, id: messageId, topic: data.message_thread_id })
    if (method === "sendMessage" && text.startsWith("作品已發布：")) {
      if (receipt.fail) {
        receipt.fail = false
        throw new Error("Synthetic Telegram delivery failure")
      }
      receipt.text = text
    }
    const markup = data.reply_markup as InlineKeyboardMarkup | undefined
    const button = markup?.inline_keyboard[0]?.[0]
    if (method === "editMessageReplyMarkup" && button && "callback_data" in button) {
      buttons.push({ data: button.callback_data, id: messageId })
    }
    return {
      ok: true,
      result: {
        message_id: messageId,
        chat,
        from: botInfo,
        date: 1,
        text,
        rich_message: { blocks: [{ type: "paragraph", text }] },
      },
    } as never
  }
  telegram.bot.api.config.use(transport)
  const click = (
    button: { data: string; id: number },
    messageId = button.id,
    from: User = user,
    thread = topicId,
  ) => {
    const update: Update = {
      update_id: ++sequence,
      callback_query: {
        id: `click-${sequence}`,
        from,
        chat_instance: "fixture",
        data: button.data,
        message: {
          message_id: messageId,
          chat,
          from: botInfo,
          date: 1,
          text: "Project notice",
          ...topic(thread),
        },
      },
    }
    return telegram.bot.handleUpdate(update)
  }
  const send = async (reply?: number, from: User = user, thread = topicId) => {
    await telegram.bot.handleUpdate({
      update_id: ++sequence,
      message: {
        message_id: sequence,
        chat,
        from,
        date: 1,
        ...topic(thread),
        text: reply ? "Change my project" : "@test_bot Prepare my interactive project",
        ...(reply
          ? {
              reply_to_message: {
                message_id: reply,
                chat,
                from: botInfo,
                date: 1,
                text: "Project notice",
                reply_to_message: undefined,
              },
            }
          : {}),
      },
    })
  }
  const submit = async (reply?: number) => {
    const start = buttons.length
    pi.enqueue(threeProjectToolName, { path: "demo" }, false)
    pi.enqueueAnswer("Preview prepared. Review it in Telegram.")
    await send(reply)
    const button = buttons.slice(start).find(({ data }) => data.startsWith("three:confirm:"))
    if (!button) throw new Error("Missing project confirmation")
    return button
  }
  const reopen = async () => {
    await registry.dispose()
    const resumed = createRegistry()
    close.push(() => resumed.dispose())
    return resumed
  }
  return {
    pi,
    registry,
    reopen,
    bot: telegram.bot,
    control,
    store,
    owner,
    source,
    get,
    receipt,
    buttons,
    messages,
    worker,
    click,
    submit,
    send,
  }
}

it.each([privateChat, group])(
  "publishes only the confirmed build, updates the same site by reply, and withdraws all assets in a $type chat",
  async (chat) => {
    const { submit, click, store, owner, get, source, receipt, buttons, worker } = await setup(chat)
    const first = await submit()
    const target = store.target(owner, first.id)
    if (!target) throw new Error("Project is not bound to its preview")
    const host = `${target.projectId}.sumire.example.test`
    expect(await get(host, "/")).toMatchObject({ status: 404 })
    await click(first, first.id + 9000)
    expect(await get(host, "/")).toMatchObject({ status: 404 })
    source.text = "changed without confirmation"
    receipt.fail = true
    await click(first)
    expect(await get(host, "/v/1/view.js")).toMatchObject({
      status: 200,
      body: "console.log('original')",
    })
    expect(buttons.some(({ data }) => data.startsWith("three:withdraw:"))).toBe(false)
    await click(first)
    expect(await get("sumire.example.test", "/")).toMatchObject({ status: 404 })
    expect(await get(host, "/")).toMatchObject({ status: 302, redirect: "/v/1/index.html" })
    expect(receipt.text).toContain(`https://${host}/`)
    const firstPublication = buttons.at(-1)
    if (!firstPublication) throw new Error("Missing publication notice")
    source.text = "updated"
    const second = await submit(firstPublication.id)
    expect(store.target(owner, second.id)?.projectId).toBe(target.projectId)
    expect(await get(host, "/")).toMatchObject({ status: 302, redirect: "/v/1/index.html" })
    await click(second)
    expect(await get(host, "/")).toMatchObject({ status: 302, redirect: "/v/2/index.html" })
    expect(await get(host, "/v/2/view.js")).toMatchObject({
      status: 200,
      body: "console.log('updated')",
    })
    expect(await get(host, "/v/1/view.js")).toMatchObject({ status: 404 })
    const lastPublication = buttons.at(-1)
    if (!lastPublication) throw new Error("Missing updated publication notice")
    await click(lastPublication)
    expect(await get(host, "/")).toMatchObject({ status: 404 })
    expect(await get(host, "/v/2/view.js")).toMatchObject({ status: 404 })
    expect(worker.build).toHaveBeenCalledTimes(2)
  },
)

it("keeps forum previews and publication in the topic and follows the creator's later replies", async () => {
  const { pi, store, owner, send, submit, click, messages, buttons, worker } = await setup(
    forum,
    42,
  )
  const first = await submit()
  const photos = messages.filter(({ method }) => method === "sendPhoto")
  expect(photos.map(({ topic }) => topic)).toEqual([42, 42])
  expect(messages.find(({ id }) => id === first.id)).toMatchObject({
    topic: 42,
    text: expect.stringContaining("只有建立者"),
  })
  const target = store.target(owner, first.id)
  expect(target).toBeDefined()
  expect(store.target(owner, photos[0]?.id)).toEqual(target)
  const latest = (label: string) => {
    const message = messages.findLast(({ text }) => text.includes(label))
    if (!message) throw new Error("Missing answer")
    return message.id
  }
  const answer = latest("Preview prepared")
  await click(first, first.id, other)
  await click(first, first.id, user, 43)
  expect(buttons).toHaveLength(1)
  await click(first)
  const publication = buttons.at(-1)
  if (!publication || publication === first) throw new Error("Missing publication")
  expect(messages.find(({ id }) => id === publication.id)?.topic).toBe(42)
  await click(publication, publication.id, other)
  expect(store.target(owner, publication.id)?.revision).toBe(1)

  pi.enqueueAnswer("Which part?")
  await send(answer)
  pi.enqueueAnswer("Which color?")
  await send(latest("Which part?"))
  const tail = latest("Which color?")
  for (const [sender, thread] of [
    [other, 42],
    [user, 43],
  ] as const) {
    pi.enqueue(threeProjectToolName, { path: "demo" })
    await send(tail, sender, thread)
  }
  expect(worker.build).toHaveBeenCalledTimes(1)
  const updated = await submit(tail)
  expect(store.target(owner, updated.id)).toEqual({ ...target, revision: 1 })
  await click(updated)
  expect(store.target(owner, first.id)?.revision).toBe(2)

  pi.enqueueAnswer("Another change?")
  await send(publication.id)
  const last = await submit(latest("Another change?"))
  expect(store.target(owner, last.id)).toEqual({ ...target, revision: 2 })
})

it("rechecks the group's applied tool permission before publishing", async () => {
  const f = await setup(group)
  const preview = await f.submit()
  const { policy, revision } = f.control.snapshot()
  f.control.save({ ...policy, tools: [] }, revision, "7")
  f.control.applied(revision + 1, true)
  await f.click(preview)
  expect(f.store.target(f.owner, preview.id)?.revision).toBe(0)
  expect(f.buttons).toHaveLength(1)
})

it("recovers a completed group preview in the original topic without re-running the build", async () => {
  const f = await setup(forum, 42)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  const answer = await f.registry.submit(forum.id, "Prepare my project", {
    routing: "main",
    projectAdmission: { userId: user.id, topicId: 42 },
    delivery: { mode: "default", sourceMessageId: 8 },
  })
  if (answer.kind !== "completed" || !answer.projectPreview) throw new Error("Preview missing")
  const registry = await f.reopen()
  const delivery = createTelegramDelivery(
    {
      isConfigured: false,
      publish: async () => {
        throw new Error("Unexpected Morsel publication")
      },
    },
    f.pi.logger,
  )
  await recoverTelegramResponses(f.bot, registry, delivery, [forum.id], f.pi.logger, {
    store: f.store,
    authorize: (owner) => assertThreeProjectAccess(f.control, owner),
  })
  await vi.waitFor(() => expect(f.buttons).toHaveLength(1))
  expect(
    f.messages
      .filter(({ method }) => method === "sendPhoto" || method === "sendMessage")
      .map(({ topic }) => topic),
  ).toEqual([42, 42, 42])
  expect(f.worker.build).toHaveBeenCalledTimes(1)
  expect(f.store.target(f.owner, f.buttons[0]?.id)).toEqual({
    projectId: answer.projectPreview.projectId,
    revision: 0,
  })
})

it("links interrupted group progress without replaying revoked work and forgets the link on reset", async () => {
  const f = await setup(forum, 42)
  const preview = await f.submit()
  const target = f.store.target(f.owner, preview.id)
  if (!target) throw new Error("Missing project binding")
  const release = f.pi.pauseNextRequest()
  const before = f.pi.requests.length
  const interrupted = f.registry
    .submit(forum.id, "Discuss changes", {
      routing: "reply",
      replyToMessageId: preview.id,
      projectAdmission: {
        userId: user.id,
        topicId: 42,
        replyToBotMessageId: preview.id,
        projectId: target.projectId,
      },
      delivery: { mode: "default", sourceMessageId: 1001, statusMessageId: 1002 },
    })
    .catch(() => undefined)
  try {
    await vi.waitFor(() => expect(f.pi.requests).toHaveLength(before + 1))
    await f.registry.dispose()
    await interrupted
    await vi.waitFor(() => expect(f.pi.disconnectedRequests).toBeGreaterThan(0))
  } finally {
    release()
  }
  const { policy, revision } = f.control.snapshot()
  f.control.save(policy, revision, "7")
  f.control.applied(revision + 1, true)
  const registry = await f.reopen()
  const deliver = vi.fn(async () => true)
  await registry.recover([forum.id], deliver)
  expect(f.pi.requests).toHaveLength(before + 1)
  const edit = async (id: number) => {
    f.pi.enqueue(threeProjectToolName, { path: "demo" })
    const result = await registry.submit(forum.id, "Update", {
      routing: "reply",
      replyToMessageId: 1002,
      projectAdmission: { userId: user.id, topicId: 42, replyToBotMessageId: 1002 },
      delivery: { mode: "default", sourceMessageId: id },
    })
    if (result.kind !== "completed") throw new Error("No response")
    return result.projectPreview?.projectId
  }
  expect(await edit(1003)).toBe(target.projectId)
  await registry.reset(forum.id)
  expect(await edit(1004)).toBeUndefined()
  expect(f.worker.build).toHaveBeenCalledTimes(2)
  expect(deliver).not.toHaveBeenCalled()
})
