import { once } from "node:events"
import { request } from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { crc32, deflateSync } from "node:zlib"
import { createThreeProjectDisplay } from "@narumitw/sumire-three-projects/display"
import { threeProjectLimits } from "@narumitw/sumire-three-projects/types"
import { ThreeProjectWorkerError } from "@narumitw/sumire-three-projects/worker"
import type { Transformer } from "grammy"
import type { InlineKeyboardMarkup, Update, User } from "grammy/types"
import { afterEach, expect, it, vi } from "vitest"
import { McpAdmin } from "../src/admin/mcp.js"
import { threeSceneToolNames } from "../src/agent/durable/three-scenes.js"
import { ChatSessionRegistry } from "../src/agent/session-registry.js"
import { loadSettings, sumireOriginSchema } from "../src/config/settings.js"
import { SceneStore } from "../src/scenes/store.js"
import { createTelegramAgentBot } from "../src/telegram/bot.js"
import { createTelegramDelivery } from "../src/telegram/delivery.js"
import { telegramCanvas } from "../src/telegram/live-canvas.js"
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

async function setup(
  chat: typeof privateChat | typeof group | typeof forum,
  topicId?: number,
  live = false,
  vmBackend: "qemu" | "native" = "qemu",
) {
  const owner = { userId: user.id, chatId: chat.id, topicId }
  const topic = (id = topicId) => (id ? { is_topic_message: true, message_thread_id: id } : {})
  const { admin, threeProjectsBaseDomain } = loadSettings({
    BOT_ADMIN_ID: "7",
    SUMIRE_ORIGIN,
    BOT_VM_BACKEND: vmBackend,
  })
  const displayOrigin = sumireOriginSchema.parse(SUMIRE_ORIGIN)
  if (!threeProjectsBaseDomain || !displayOrigin) throw new Error("Missing project domain")
  const pi = await createPiFixture({ admin, threeProjectsBaseDomain, vmBackend })
  close.push(pi.cleanup)
  const control = new TestAdminStore(
    path.join(pi.root, "projects-admin.sqlite"),
    new Set([chat.id]),
    7,
  )
  close.push(() => control.close())
  const policy = control.snapshot().policy
  const scenes = new SceneStore(path.join(pi.root, "scenes.sqlite"))
  close.push(() => scenes.close())
  policy.tools = [threeProjectToolName, ...(live ? threeSceneToolNames : [])]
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
    build: vi.fn(async (_workspace?: string, _path?: string, _signal?: AbortSignal) => ({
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
    {
      store: control,
      mcp,
      projects: { store, worker },
      ...(live
        ? {
            scenes,
            sendCanvas: (...args) => telegramCanvas(telegram.bot.api)(...args),
          }
        : {}),
    },
  )
  const createRegistry = () =>
    new ChatSessionRegistry(factory.create, pi.settings.botSessionLogDir, pi.logger, {
      control,
      replyTreeEnabled: true,
    })
  const registry = createRegistry()
  close.push(() => registry.dispose())
  const telegram: ReturnType<typeof createTelegramAgentBot> = createTelegramAgentBot(
    { ...pi.settings, botToken: "offline-test-token" },
    registry,
    pi.logger,
    { control, botInfo, projectStore: store, scenes },
  )
  const buttons: Array<{ data: string; id: number }> = []
  let id = 500
  let sequence = 0
  const messages: Array<{ method: string; text: string; id: number; topic: unknown }> = []
  const receipt = { fail: false, failEdit: false, text: "" }
  const canvas = { sent: vi.fn(async () => {}) }
  const transport: Transformer = async (_previous, method, payload) => {
    const data = payload as Record<string, unknown>
    const messageId = typeof data.message_id === "number" ? data.message_id : id++
    const text = telegramPayloadText(payload) ?? ""
    messages.push({ method, text, id: messageId, topic: data.message_thread_id })
    if (method === "editMessageText" && receipt.failEdit) throw new Error("Status removed")
    if (method === "sendMessage" && text.startsWith("作品已發布：")) {
      if (receipt.fail) {
        receipt.fail = false
        throw new Error("Synthetic Telegram delivery failure")
      }
      receipt.text = text
    }
    const markup = data.reply_markup as InlineKeyboardMarkup | undefined
    const button = markup?.inline_keyboard[0]?.[0]
    if (
      method === "sendMessage" &&
      button &&
      "callback_data" in button &&
      button.callback_data.startsWith("canvas:withdraw:")
    ) {
      buttons.push({ data: button.callback_data, id: messageId })
      await canvas.sent()
    }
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
          reply_markup: { inline_keyboard: [[{ text: "Action", callback_data: button.data }]] },
        },
      },
    }
    return telegram.bot.handleUpdate(update)
  }
  const send = async (
    reply?: number,
    from: User = user,
    thread = topicId,
    ordinaryThread?: number,
  ) => {
    await telegram.bot.handleUpdate({
      update_id: ++sequence,
      message: {
        message_id: sequence,
        chat,
        from,
        date: 1,
        ...topic(thread),
        ...(ordinaryThread ? { message_thread_id: ordinaryThread } : {}),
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
  const latest = (label: string) => {
    const message = messages.findLast(({ text }) => text.includes(label))
    if (!message) throw new Error("Missing answer")
    return message.id
  }
  const failBuild = async (reply?: number) => {
    worker.build.mockRejectedValueOnce(new ThreeProjectWorkerError("timeout"))
    pi.enqueue(threeProjectToolName, { path: "demo" }, false)
    pi.enqueueAnswer("Build stopped.")
    await send(reply)
    return latest("Build stopped.")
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
  const publish = async (reply?: number, previous = false) => {
    pi.enqueue(threeProjectToolName, previous ? { previous: true } : { path: "demo" }, false)
    pi.enqueueAnswer("Updated the scene on your canvas.")
    await send(reply)
    return latest("Updated the scene on your canvas.")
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
    scenes,
    canvas,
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
    latest,
    failBuild,
    click,
    submit,
    publish,
    send,
  }
}

const outline = {
  title: "Garden",
  description: "A low platform.",
  background: "#ccddee",
  camera: { position: [4, 3, 6], target: [0, 0, 0] },
  objects: [{ shape: "box", position: [0, 0, 0], size: [2, 0.2, 2], color: "#886644" }],
}
const details = {
  ...outline,
  description: "The platform with a blue sphere.",
  objects: [
    ...outline.objects,
    { shape: "sphere", position: [0, 0.6, 0], size: [1, 1, 1], color: "#4477ff" },
  ],
}

it.each(["native", "qemu"] as const)(
  "uses the %s chat workspace and requires creator confirmation",
  async (backend) => {
    const f = await setup(privateChat, undefined, false, backend)
    const confirmation = await f.submit()
    const directory = backend === "native" ? "native-workspace" : "workspace"
    expect(f.worker.build.mock.calls[0]?.slice(0, 2)).toEqual([
      path.join(f.pi.settings.botSessionLogDir, String(privateChat.id), directory),
      "demo",
    ])
    expect(f.buttons.some((b) => b.data.startsWith("three:withdraw:"))).toBe(false)
    await f.click(confirmation, confirmation.id, other)
    expect(f.buttons.some((b) => b.data.startsWith("three:withdraw:"))).toBe(false)
    await f.click(confirmation)
    expect(f.buttons.some((b) => b.data.startsWith("three:withdraw:"))).toBe(true)
  },
)

it.each([privateChat, group, forum])(
  "publishes the exact build on the one delivered canvas without approvals or screenshots ($type)",
  async (chat) => {
    const thread = chat === forum ? 42 : undefined
    const f = await setup(chat, thread, true)
    const actor = { ...f.owner, topicId: thread ?? null }
    let accept!: () => void
    const wait = new Promise<void>((resolve) => {
      accept = resolve
    })
    f.canvas.sent.mockImplementationOnce(() => wait)
    const write = vi.spyOn(f.scenes, "update")
    f.pi.enqueue("create_three_scene", {}, false)
    f.pi.enqueue("update_three_scene", { expectedRevision: 1, scene: outline }, false)
    f.pi.enqueue("update_three_scene", { expectedRevision: 2, scene: details }, false)
    const work = f.publish()
    try {
      await vi.waitFor(() => expect(f.canvas.sent).toHaveBeenCalledOnce())
      expect(write).not.toHaveBeenCalled()
      expect(f.worker.build).not.toHaveBeenCalled()
      expect(f.pi.requests).toHaveLength(1)
      expect(JSON.stringify(f.pi.requests[0]?.messages)).toContain("FIRST call create_three_scene")
    } finally {
      accept()
    }
    await work
    const canvas = f.buttons.find(({ data }) => data.startsWith("canvas:withdraw:"))
    if (!canvas) throw new Error("No canvas notice")
    const id = f.scenes.canvasByMessage(actor, canvas.id)
    if (!id) throw new Error("No delivery receipt")
    expect(f.messages.filter((m) => m.id === canvas.id)).toEqual([
      expect.objectContaining({
        method: "sendMessage",
        text: expect.stringContaining(`${SUMIRE_ORIGIN}/three/${id}`),
        topic: thread,
      }),
    ])
    expect(f.canvas.sent).toHaveBeenCalledOnce()
    expect(write).toHaveBeenCalledTimes(2)
    expect(write.mock.calls.map((c) => c[1])).toEqual([id, id])
    expect(write.mock.invocationCallOrder[1]).toBeLessThan(
      f.worker.build.mock.invocationCallOrder[0] ?? 0,
    )
    expect(f.scenes.readOwned(actor, id)).toMatchObject({ spec: details, revision: 3 })
    const project = f.store.target(f.owner, canvas.id)
    expect(project?.revision).toBe(1)
    expect(f.store.activeCanvasRelease(actor, id)).toEqual({
      ...project,
      manifest: expect.any(String),
    })
    expect(f.buttons).toEqual([canvas])
    expect(
      f.messages.some(({ method }) => method === "sendPhoto" || method === "sendDocument"),
    ).toBe(false)
    expect(f.messages.map(({ text }) => text).join("\n")).not.toMatch(
      /確認發布|預覽|https:\/\/[a-f0-9]{32}\./u,
    )
    expect(JSON.stringify(f.pi.requests.at(-1)?.messages)).toContain(
      "published on the original public canvas",
    )
    expect(await f.get(`${project?.projectId}.sumire.example.test`, "/v/1/view.js")).toMatchObject({
      status: 404,
    })
    await f.click(canvas, canvas.id, other)
    await f.click(canvas, canvas.id + 123)
    if (thread) await f.click(canvas, canvas.id, user, thread + 1)
    expect(f.scenes.readPublic(id)).toEqual(details)
    await f.click(canvas)
    expect(f.scenes.readPublic(id)).toBeUndefined()
    f.pi.enqueue("update_three_scene", { expectedRevision: 3, scene: outline })
    await f.send(canvas.id)
    expect(f.scenes.readOwned(actor, id)).toMatchObject({ spec: details, status: "unpublished" })
  },
)

it("keeps the last public revision on failure and reuses it on a creator retry", async () => {
  const f = await setup(forum, 42, true)
  f.pi.enqueue("create_three_scene", { scene: outline }, false)
  const failed = await f.failBuild()
  const canvas = f.buttons[0]
  if (!canvas) throw new Error("No live delivery")
  const actor = { ...f.owner, topicId: 42 }
  const id = f.scenes.canvasByMessage(actor, canvas.id)
  if (!id) throw new Error("No live receipt")
  expect(f.scenes.readPublic(id)).toEqual(outline)
  expect(f.store.activeCanvasRelease(actor, id)).toBeUndefined()
  f.pi.enqueue("create_three_scene", {}, false)
  f.pi.enqueue("update_three_scene", { scene: details, expectedRevision: 2 }, false)
  const answer = await f.publish(failed)
  expect(f.scenes.readPublic(id)).toEqual(details)
  expect(f.canvas.sent).toHaveBeenCalledOnce()
  expect(f.scenes.list({}).items).toHaveLength(1)
  const release = f.store.activeCanvasRelease(actor, id)
  expect(release?.revision).toBe(1)
  await f.failBuild(answer)
  expect(f.store.activeCanvasRelease(actor, id)).toEqual(release)
  await f.publish(failed)
  expect(f.store.activeCanvasRelease(actor, id)).toEqual({ ...release, revision: 2 })
})

it("opens before a direct build and never re-sends after ambiguous Telegram delivery", async () => {
  const f = await setup(privateChat, undefined, true)
  f.canvas.sent.mockRejectedValueOnce(new Error("synthetic ambiguous send"))
  f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
  f.pi.enqueue("create_three_scene", { scene: details }, false)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.send()
  expect(f.canvas.sent).toHaveBeenCalledOnce()
  expect(f.worker.build).not.toHaveBeenCalled()
  const [row] = f.scenes.list({}).items
  if (!row) throw new Error("Missing claimed canvas")
  expect(f.scenes.canvasDelivery({ ...f.owner, topicId: null }, row.id)).toBe("sending")
  expect(f.scenes.readPublic(row.id)?.title).not.toBe(outline.title)
  const button = f.buttons[0]
  if (!button) throw new Error("Missing ambiguous message")
  await f.click(button, button.id, other)
  expect(f.scenes.readPublic(row.id)).toBeDefined()
  await f.click(button)
  expect(f.scenes.readPublic(row.id)).toBeUndefined()
})

it.each(["send", "storage"])(
  "does not fall back to a private drawing after a canvas %s failure",
  async (failure) => {
    const f = await setup(privateChat, undefined, true)
    f.pi.enqueue("create_three_scene", { scene: outline })
    await f.send()
    const first = f.scenes.list({}).items[0]
    if (!first) throw new Error("Missing first scene")
    if (failure === "send") f.canvas.sent.mockRejectedValueOnce(new Error("missing response"))
    else
      vi.spyOn(f.scenes, "openCanvas").mockImplementationOnce(() => {
        throw new Error("store failed")
      })
    f.pi.enqueue("create_three_scene", {}, false)
    f.pi.enqueue("update_three_scene", { scene: details, expectedRevision: 2 })
    await f.send()
    expect(f.scenes.readPublic(first.id)).toEqual(outline)
  },
)

it("keeps a new drawing separate from the project in the replied answer", async () => {
  const f = await setup(forum, 42, true)
  f.pi.enqueue("create_three_scene", { scene: outline }, false)
  const first = await f.publish()
  const actor = { ...f.owner, topicId: 42 }
  const id = f.scenes.list({}).items[0]?.id
  if (!id) throw new Error("Missing drawing")
  f.pi.enqueue("create_three_scene", {}, false)
  f.pi.enqueue("update_three_scene", { scene: details, expectedRevision: 1 })
  await f.send(first)
  expect(f.scenes.list({}).items).toHaveLength(2)
  expect(f.scenes.readPublic(id)).toEqual(outline)
  f.store.invalidateChat(forum.id)
  await f.publish(first)
  expect(f.store.activeCanvasRelease(actor, id)?.revision).toBe(2)
  expect(f.canvas.sent).toHaveBeenCalledTimes(2)
})

it("does not confuse a non-forum reply thread with a Telegram forum topic", async () => {
  const f = await setup(forum, undefined, true)
  f.pi.enqueue("create_three_scene", {}, false)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.send(undefined, user, undefined, 955)
  const [canvas] = f.buttons
  if (!canvas) throw new Error("Missing canvas")
  const actor = { ...f.owner, topicId: null }
  const id = f.scenes.canvasByMessage(actor, canvas.id)
  if (!id) throw new Error("Missing canvas")
  expect(f.store.activeCanvasRelease(actor, id)?.revision).toBe(1)
  await f.click(canvas)
  expect(f.scenes.readPublic(id)).toBeUndefined()
})

it("upgrades the original drawing and rebuilds the same project on creator replies only", async () => {
  const f = await setup(forum, 42, true)
  f.pi.enqueue("create_three_scene", { scene: outline })
  await f.send()
  const canvas = f.buttons[0]
  if (!canvas) throw new Error("Missing live link")
  const actor = { ...f.owner, topicId: 42 }
  const id = f.scenes.canvasByMessage(actor, canvas.id)
  if (!id) throw new Error("No canvas receipt")
  for (const [sender, topic] of [
    [other, 42],
    [user, 99],
  ] as const) {
    f.pi.enqueue(threeProjectToolName, { path: "demo" })
    await f.send(canvas.id, sender, topic)
  }
  expect(f.worker.build).not.toHaveBeenCalled()
  const first = await f.publish(canvas.id)
  const release = f.store.activeCanvasRelease(actor, id)
  if (!release) throw new Error("Missing project")
  expect(release.revision).toBe(1)
  f.source.text = "edited"
  await f.publish(canvas.id)
  const edited = f.store.activeCanvasRelease(actor, id)
  expect(edited).toMatchObject({ projectId: release.projectId, revision: 2 })
  expect(edited?.manifest).not.toEqual(release.manifest)
  f.pi.enqueueAnswer("Which part?")
  await f.send(first)
  await f.publish(f.latest("Which part?"), true)
  expect(f.worker.preview).toHaveBeenCalledOnce()
  expect(f.store.activeCanvasRelease(actor, id)).toEqual({ ...release, revision: 3 })
  expect(f.scenes.readPublic(id)).toEqual(outline)
  expect(f.canvas.sent).toHaveBeenCalledOnce()
  await f.click(canvas)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.send(canvas.id)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.send(first)
  expect(f.worker.build).toHaveBeenCalledTimes(2)
})

it("allows a scene-only reply to the original canvas but not an unrelated actor or topic", async () => {
  const f = await setup(forum, 42, true)
  f.pi.enqueue("create_three_scene", {})
  await f.send()
  const id = f.buttons[0]?.id
  if (!id) throw new Error("Missing live link")
  const update = vi.spyOn(f.scenes, "update")
  for (const [sender, topic] of [
    [other, 42],
    [user, 99],
  ] as const) {
    f.pi.enqueue("update_three_scene", { expectedRevision: 1, scene: outline })
    await f.send(id, sender, topic)
  }
  expect(update).not.toHaveBeenCalled()
  f.pi.enqueue("update_three_scene", { expectedRevision: 1, scene: outline })
  await f.send(id)
  expect(update).toHaveBeenCalledOnce()
  expect(f.scenes.list({}).items[0]?.title).toBe(outline.title)
  expect(f.canvas.sent).toHaveBeenCalledOnce()
})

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
  const { pi, store, owner, send, submit, click, messages, buttons, worker, latest } = await setup(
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

it("retries only the creator's exact failed first build, not text, a follow-up, or rollback", async () => {
  const f = await setup(forum, 42)
  const failed = await f.failBuild()
  f.pi.enqueueAnswer("Build stopped.")
  await f.send()
  const unrelated = f.latest("Build stopped.")
  f.pi.enqueueAnswer("Let's discuss it.")
  await f.send(failed)
  const followUp = f.latest("Let's discuss it.")
  for (const [id, sender, topic] of [
    [failed, other, 42],
    [failed, user, 43],
    [unrelated, user, 42],
    [followUp, user, 42],
    [9999, user, 42],
  ] as const) {
    f.pi.enqueue(threeProjectToolName, { path: "demo" })
    await f.send(id, sender, topic)
  }
  f.pi.enqueue(threeProjectToolName, { previous: true })
  await f.send(failed)
  expect(f.worker.preview).not.toHaveBeenCalled()
  expect(f.worker.build).toHaveBeenCalledTimes(1)
  expect(f.buttons).toHaveLength(0)
  const success = await f.submit(failed)
  const target = f.store.target(f.owner, success.id)
  expect(target?.revision).toBe(0)
  await f.click(success, success.id, other)
  expect(f.store.target(f.owner, success.id)?.revision).toBe(0)
  expect(f.store.target(f.owner, (await f.submit(failed)).id)).toEqual(target)
})

it.each([false, true])(
  "links a replacement failure notice to the same retry (recovery=%s)",
  async (recover) => {
    const f = await setup(forum, 42)
    f.receipt.failEdit = true
    f.worker.build.mockRejectedValueOnce(new ThreeProjectWorkerError("timeout"))
    f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
    f.pi.enqueueFailure()
    let registry = f.registry
    if (recover) {
      await registry.submit(forum.id, "Build", {
        routing: "main",
        projectAdmission: { userId: user.id, topicId: 42 },
        delivery: { mode: "default", sourceMessageId: 1001, statusMessageId: 1002 },
      })
      registry = await f.reopen()
      const delivery = createTelegramDelivery(
        {
          isConfigured: false,
          publish: async () => {
            throw new Error("Unexpected publication")
          },
        },
        f.pi.logger,
      )
      await recoverTelegramResponses(f.bot, registry, delivery, [forum.id], f.pi.logger)
      await vi.waitFor(() =>
        expect(f.messages.some(({ method }) => method === "sendRichMessage")).toBe(true),
      )
    } else {
      await f.send()
    }
    const status = f.messages.find(({ method }) => method === "editMessageText")
    const sent = f.messages.findLast(({ method }) => method === "sendRichMessage")
    if (!sent || !status || sent.id === status.id) throw new Error("Expected a replacement")
    expect(sent.topic).toBe(42)
    f.pi.enqueue(threeProjectToolName, { path: "demo" })
    const projectId = await replyBuild(registry, sent.id, 1003)
    expect(projectId).toBeDefined()
    f.pi.enqueue(threeProjectToolName, { path: "demo" })
    expect(await replyBuild(registry, status.id, 1004)).toBe(projectId)
  },
)

it("replaces only an undelivered orphan when the retry save outlives the durable commit", async () => {
  const f = await setup(forum, 42)
  const failed = await f.failBuild()
  const save = f.store.save.bind(f.store)
  let orphan: ReturnType<typeof save> | undefined
  vi.spyOn(f.store, "save").mockImplementationOnce((...args) => {
    orphan = save(...args)
    throw new Error("Interrupted before the durable commit")
  })
  f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
  f.pi.enqueueAnswer("Interrupted.")
  await f.send(failed)
  if (!orphan) throw new Error("Expected a saved draft")
  expect(f.buttons).toHaveLength(0)
  f.source.text = "fresh"
  const success = await f.submit(failed)
  expect(f.store.target(f.owner, success.id)?.projectId).toBe(orphan.projectId)
  expect(f.store.preview(f.owner, orphan.id)).toBeUndefined()
  await f.click(success)
  expect(await f.get(`${orphan.projectId}.sumire.example.test`, "/v/1/view.js")).toMatchObject({
    status: 200,
    body: "console.log('fresh')",
  })
})

it("stops drawing without withdrawing the canvas or saving a late worker result", async () => {
  const f = await setup(forum, 42, true)
  const logs = vi.spyOn(f.pi.logger, "info")
  const build = f.worker.build.getMockImplementation()
  if (!build) throw new Error("Missing fixture worker")
  const publish = vi.spyOn(f.store, "publishCanvas")
  f.worker.build.mockImplementationOnce(async (_, _path, signal) => {
    if (!signal) throw new Error("Missing cancellation signal")
    await once(signal, "abort")
    return build()
  })
  f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
  const pending = f.registry
    .submit(forum.id, "Build", {
      routing: "main",
      sceneActor: { userId: user.id, topicId: 42, hasReply: false },
      projectAdmission: { userId: user.id, topicId: 42, liveCanvas: true },
      delivery: { mode: "default", sourceMessageId: 1001, statusMessageId: 1002 },
    })
    .catch(() => undefined)
  await vi.waitFor(() => expect(f.worker.build).toHaveBeenCalledOnce())
  expect(await f.registry.cancel(forum.id)).toBe(true)
  await pending
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  expect(await replyBuild(f.registry, 1002, 1003)).toBeUndefined()
  expect(f.worker.build).toHaveBeenCalledOnce()
  expect(publish).not.toHaveBeenCalled()
  const [canvas] = f.scenes.list({}).items
  if (!canvas) throw new Error("Missing canvas")
  expect(f.scenes.readOwned({ ...f.owner, topicId: 42 }, canvas.id)).toMatchObject({
    status: "published",
    revision: 1,
  })
  expect(logs.mock.calls.map(([, fields]) => fields)).toContainEqual(
    expect.objectContaining({
      "event.name": "three.canvas.revision",
      "three.step": "stop",
      "operation.outcome": "cancelled",
    }),
  )
})

it("does not grant a first-build retry for a save failure", async () => {
  const f = await setup(group)
  const info = vi.spyOn(f.pi.logger, "info")
  const warn = vi.spyOn(f.pi.logger, "warn")
  vi.spyOn(f.store, "save").mockImplementationOnce(() => {
    throw new Error("Project limit reached")
  })
  f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
  f.pi.enqueueAnswer("Could not save.")
  await f.send()
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.send(f.latest("Could not save."))
  expect(warn.mock.calls.map(([, fields]) => fields)).toContainEqual(
    expect.objectContaining({
      "event.name": "three.project.delivery",
      "three.step": "save",
      "operation.outcome": "error",
    }),
  )
  expect(info.mock.calls.map(([, fields]) => fields)).toContainEqual(
    expect.objectContaining({
      "event.name": "three.project.attempt",
      "three.reason": "unlinked",
      "operation.outcome": "rejected",
    }),
  )
  expect(f.worker.build).toHaveBeenCalledTimes(1)
  expect(f.buttons).toHaveLength(0)
})

it("keeps a successful second attempt in one request and failed edits on the real project", async () => {
  const f = await setup(privateChat)
  f.worker.build.mockRejectedValueOnce(new ThreeProjectWorkerError("preview"))
  f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
  const first = await f.submit()
  expect(f.worker.build).toHaveBeenCalledTimes(2)
  const answer = f.latest("Preview prepared")
  await f.click(first)
  const failedEdit = await f.failBuild(answer)
  const updated = await f.submit(failedEdit)
  const target = f.store.target(f.owner, first.id)
  expect(target?.revision).toBe(1)
  expect(f.store.target(f.owner, updated.id)).toEqual(target)
  await f.click(updated)
  f.pi.enqueue(threeProjectToolName, { previous: true })
  await f.send(failedEdit)
  expect(f.worker.preview).toHaveBeenCalledTimes(1)
  expect(f.store.target(f.owner, f.buttons.at(-1)?.id)).toEqual({ ...target, revision: 2 })
})

async function replyBuild(
  registry: ChatSessionRegistry,
  messageId: number,
  sourceMessageId: number,
  chatId: number = forum.id,
) {
  const result = await registry.submit(chatId, "Try again", {
    routing: "reply",
    replyToMessageId: messageId,
    projectAdmission: { userId: user.id, topicId: 42, replyToBotMessageId: messageId },
    delivery: { mode: "default", sourceMessageId },
  })
  if (result.kind !== "completed") throw new Error("No response")
  return result.projectPreview?.projectId
}

it("shares one retry across failed replies and concurrent forks after restart", async () => {
  const f = await setup(forum, 42)
  const first = await f.failBuild()
  const second = await f.failBuild(first)
  const registry = await f.reopen()
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const build = f.worker.build.getMockImplementation()
  if (!build) throw new Error("Missing fixture worker")
  f.worker.build.mockImplementationOnce(async () => {
    await gate
    return build()
  })
  f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
  const slow = replyBuild(registry, first, 1001)
  let projectId: string | undefined
  try {
    await vi.waitFor(() => expect(f.worker.build).toHaveBeenCalledTimes(3))
    f.pi.enqueue(threeProjectToolName, { path: "demo" })
    projectId = await replyBuild(registry, second, 1002)
    expect(projectId).toBeDefined()
  } finally {
    f.pi.enqueueAnswer()
    release()
  }
  expect(await slow).toBeUndefined()
  for (const id of [first, second]) {
    f.pi.enqueue(threeProjectToolName, { path: "demo" })
    expect(await replyBuild(registry, id, 1003 + id)).toBe(projectId)
  }
})

it("recovers an unanswered worker failure by exact chat status without replay and forgets it on reset", async () => {
  const f = await setup(forum, 42)
  const { policy, revision } = f.control.snapshot()
  policy.groups.push(group.id)
  f.control.save(policy, revision, "7")
  f.control.applied(revision + 1, true)
  f.worker.build.mockRejectedValueOnce(new ThreeProjectWorkerError("build"))
  f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
  f.pi.enqueueFailure()
  const result = await f.registry.submit(forum.id, "Build", {
    routing: "main",
    projectAdmission: { userId: user.id, topicId: 42 },
    delivery: { mode: "default", sourceMessageId: 1001, statusMessageId: 1002 },
  })
  expect(result.kind).toBe("no_response")
  const registry = await f.reopen()
  const delivered = vi.fn(async () => true)
  await registry.recover([forum.id], delivered)
  await vi.waitFor(() => expect(delivered).toHaveBeenCalledOnce())
  expect(f.pi.requests).toHaveLength(2)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  expect(await replyBuild(registry, 1002, 1003, group.id)).toBeUndefined()
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  expect(await replyBuild(registry, 1002, 1004)).toBeDefined()
  await registry.reset(forum.id)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  expect(await replyBuild(registry, 1002, 1005)).toBeUndefined()
  expect(f.worker.build).toHaveBeenCalledTimes(2)
})

it.each([false, true])(
  "recovers a live receipt without preview delivery or replay (withdrawn=%s)",
  async (withdrawn) => {
    const f = await setup(forum, 42, true)
    const input = {
      routing: "main" as const,
      sceneActor: { userId: user.id, topicId: 42, hasReply: false },
      projectAdmission: { userId: user.id, topicId: 42, liveCanvas: true as const },
      delivery: { mode: "default" as const, sourceMessageId: 321, statusMessageId: 322 },
    }
    f.pi.enqueue("create_three_scene", {}, false)
    f.pi.enqueue("create_three_scene", {}, false)
    f.pi.enqueue("update_three_scene", { scene: outline, expectedRevision: 1 }, false)
    f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
    f.pi.enqueueAnswer("")
    const result = await f.registry.submit(forum.id, "Draw", input)
    expect(result).toMatchObject({
      kind: "completed",
      text: "作品已發布到原畫布。",
      projectPreview: { published: { revision: 1 } },
    })
    const registry = await f.reopen()
    const [button] = f.buttons
    if (!button) throw new Error("No canvas message")
    if (withdrawn) await f.click(button)
    const delivery = createTelegramDelivery(
      {
        isConfigured: false,
        publish: async () => {
          throw new Error("Unexpected publication")
        },
      },
      f.pi.logger,
    )
    await recoverTelegramResponses(f.bot, registry, delivery, [forum.id], f.pi.logger, {
      store: f.store,
      scenes: f.scenes,
      authorize: (owner) => assertThreeProjectAccess(f.control, owner),
    })
    await vi.waitFor(() =>
      expect(f.messages.find(({ id }) => id === 322)?.text).toContain(
        withdrawn ? "無法確認" : "作品已發布到原畫布。",
      ),
    )
    expect(f.buttons).toEqual([button])
    expect(
      f.messages.some(({ method }) => method === "sendPhoto" || method === "sendDocument"),
    ).toBe(false)
    expect(f.worker.build).toHaveBeenCalledOnce()
    expect(f.canvas.sent).toHaveBeenCalledOnce()
    const scenes = f.scenes.list({}).items
    expect(scenes).toHaveLength(1)
    expect(f.scenes.readOwned({ ...f.owner, topicId: 42 }, scenes[0]?.id ?? "")).toMatchObject({
      revision: 2,
      spec: outline,
      status: withdrawn ? "unpublished" : "published",
    })
  },
)

it.each(["withdraw", "update_three_scene", threeProjectToolName])(
  "keeps the current release when a live edit loses access during build: %s",
  async (change) => {
    const f = await setup(forum, 42, true)
    const reply = await f.publish()
    const canvas = f.buttons[0]
    if (!canvas) throw new Error("Missing canvas")
    const actor = { ...f.owner, topicId: 42 }
    const canvasId = f.scenes.canvasByMessage(actor, canvas.id)
    if (!canvasId) throw new Error("No canvas")
    const release = f.store.activeCanvasRelease(actor, canvasId)
    expect(release?.revision).toBe(1)
    const build = f.worker.build.getMockImplementation()
    if (!build) throw new Error("Missing worker")
    f.worker.build.mockImplementationOnce(async () => {
      if (change === "withdraw") f.scenes.unpublish(actor, canvasId, "withdraw")
      else {
        const allowed = f.control.allowsTool.bind(f.control)
        vi.spyOn(f.control, "allowsTool").mockImplementation(
          (chat, name, server) => name !== change && allowed(chat, name, server),
        )
      }
      return build()
    })
    f.pi.enqueue(threeProjectToolName, { path: "demo" })
    await f.send(reply)
    expect(f.worker.build).toHaveBeenCalledTimes(2)
    expect(f.store.activeCanvasRelease(actor, canvasId)).toEqual(release)
    expect(f.buttons).toEqual([canvas])
    expect(
      f.messages.some(({ method }) => method === "sendPhoto" || method === "sendDocument"),
    ).toBe(false)
    expect(JSON.stringify(f.messages)).not.toContain(`${release?.projectId}.sumire.example.test`)
  },
)

it("does not turn a live retry into a standalone project after losing a scene grant", async () => {
  const f = await setup(forum, 42, true)
  const failed = await f.failBuild()
  const registry = await f.reopen()
  const allowed = f.control.allowsTool.bind(f.control)
  vi.spyOn(f.control, "allowsTool").mockImplementation(
    (chat, name, server) => name !== "update_three_scene" && allowed(chat, name, server),
  )
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  const result = await registry.submit(forum.id, "Retry my live build", {
    routing: "reply",
    replyToMessageId: failed,
    sceneActor: { userId: user.id, topicId: 42, hasReply: true },
    projectAdmission: {
      userId: user.id,
      topicId: 42,
      replyToBotMessageId: failed,
      liveCanvas: true,
    },
    delivery: { mode: "default", sourceMessageId: 1001 },
  })
  expect(result).not.toHaveProperty("projectPreview")
  expect(f.worker.build).toHaveBeenCalledOnce()
  expect(f.canvas.sent).toHaveBeenCalledOnce()
})

it("does not open or expose a drawing when a required scene grant is unavailable", async () => {
  const f = await setup(group, undefined, true)
  const { policy, revision } = f.control.snapshot()
  policy.tools = policy.tools.filter((name) => name !== "update_three_scene")
  f.control.save(policy, revision, "7")
  f.control.applied(revision + 1, true)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.send()
  expect(f.worker.build).toHaveBeenCalledOnce()
  expect(f.canvas.sent).not.toHaveBeenCalled()
  expect(f.scenes.list({}).items).toHaveLength(0)
})

it("rejects a revoked scene permission after Telegram accepted the link", async () => {
  const f = await setup(group, undefined, true)
  f.canvas.sent.mockImplementationOnce(async () => {
    const { policy, revision } = f.control.snapshot()
    policy.tools = []
    f.control.save(policy, revision, "7")
    f.control.applied(revision + 1, true)
  })
  const warnings = vi.spyOn(f.pi.logger, "info")
  f.pi.enqueue("create_three_scene", { scene: outline }, false)
  await f.send()
  const [canvas] = f.scenes.list({}).items
  if (!canvas) throw new Error("Missing canvas")
  expect(f.scenes.readOwned({ ...f.owner, topicId: null }, canvas.id)).toMatchObject({
    revision: 1,
  })
  expect(warnings.mock.calls.map(([, entry]) => entry)).toContainEqual(
    expect.objectContaining({
      "event.name": "three.canvas.delivery",
      "three.reason": "permission_denied",
    }),
  )
})

it("correlates drawing events without logging scene data, public links or raw transport errors", async () => {
  const f = await setup(group, undefined, true)
  const info = vi.spyOn(f.pi.logger, "info")
  const warn = vi.spyOn(f.pi.logger, "warn")
  f.pi.enqueue("create_three_scene", {}, false)
  f.pi.enqueue("update_three_scene", { expectedRevision: 1, scene: details }, false)
  f.worker.build.mockRejectedValueOnce(
    new ThreeProjectWorkerError("asset", "model", "not_in_manifest"),
  )
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.send()
  expect(JSON.stringify(f.pi.requests.at(-1)?.messages)).toContain("model (not_in_manifest)")
  const events = [...info.mock.calls, ...warn.mock.calls]
    .map(([, fields]) => fields as Record<string, unknown>)
    .filter((fields) => String(fields?.["event.name"]).startsWith("three."))
  expect(events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ "three.step": "receipt", "operation.outcome": "delivered" }),
      expect.objectContaining({ "event.name": "three.canvas.revision", "three.revision": 2 }),
      expect.objectContaining({ "event.name": "three.project.attempt", "three.reason": "asset" }),
    ]),
  )
  const linked = events.filter((event) => !String(event["event.name"]).startsWith("three.worker."))
  expect(new Set(linked.map((event) => event["pi.request_id"])).size).toBe(1)
  expect(linked[0]?.["pi.request_id"]).toEqual(expect.any(String))
  for (const value of [
    details.description,
    SUMIRE_ORIGIN,
    "demo",
    "telegram.chat_id",
    "canvas:withdraw:",
    f.scenes.list({}).items[0]?.id,
  ])
    expect(JSON.stringify(events)).not.toContain(value)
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

it.each([false, true])(
  "recovers previews without auto-publishing legacy work (canvas=%s)",
  async (live) => {
    const f = await setup(forum, 42, live)
    f.pi.enqueue(threeProjectToolName, { path: "demo" })
    const answer = await f.registry.submit(forum.id, "Prepare my project", {
      routing: "main",
      ...(live && { sceneActor: { userId: user.id, topicId: 42, hasReply: false } }),
      projectAdmission: { userId: user.id, topicId: 42 },
      delivery: { mode: "default", sourceMessageId: 8 },
    })
    if (answer.kind !== "completed" || !answer.projectPreview || !("id" in answer.projectPreview))
      throw new Error("Preview missing")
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
      scenes: f.scenes,
      authorize: (owner) => assertThreeProjectAccess(f.control, owner),
    })
    await vi.waitFor(() => expect(f.buttons).toHaveLength(live ? 2 : 1))
    expect(
      f.messages
        .filter(({ method }) => method === "sendPhoto" || method === "sendMessage")
        .map(({ topic }) => topic),
    ).toEqual(live ? [42, 42, 42, 42] : [42, 42, 42])
    expect(f.worker.build).toHaveBeenCalledTimes(1)
    expect(f.store.target(f.owner, f.buttons.at(-1)?.id)).toEqual({
      projectId: answer.projectPreview.projectId,
      revision: 0,
    })
  },
)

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
