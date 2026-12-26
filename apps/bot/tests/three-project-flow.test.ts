import { once } from "node:events"
import { request } from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { crc32, deflateSync } from "node:zlib"
import { digest, makeManifest } from "@narumitw/sumire-three-projects/artifacts"
import { createThreeProjectDisplay } from "@narumitw/sumire-three-projects/display"
import { threeProjectLimits } from "@narumitw/sumire-three-projects/types"
import { ThreeProjectWorkerError } from "@narumitw/sumire-three-projects/worker"
import type { Transformer } from "grammy"
import type { InlineKeyboardMarkup, Update, User } from "grammy/types"
import { afterEach, expect, it, vi } from "vitest"
import { McpAdmin } from "../src/admin/mcp.js"
import { ChatSessionRegistry } from "../src/agent/session-registry.js"
import { loadSettings, sumireOriginSchema } from "../src/config/settings.js"
import { SceneStore } from "../src/scenes/store.js"
import { createTelegramAgentBot } from "../src/telegram/bot.js"
import { createTelegramDelivery } from "../src/telegram/delivery.js"
import { telegramCanvas } from "../src/telegram/live-canvas.js"
import { recoverTelegramResponses } from "../src/telegram/recovery.js"
import { assertThreeProjectAccess } from "../src/three-projects/access.js"
import { ThreeProjectStore } from "../src/three-projects/store.js"
import {
  liveCanvasToolNames,
  openCanvasToolName,
  readProjectToolName,
  threeProjectToolName,
  unpublishSceneToolName,
} from "../src/three-projects/types.js"
import { TestAdminStore } from "./helpers/admin-store.js"
import { createPiFixture } from "./helpers/pi-fixture.js"
import { createTestSessionFactory } from "./helpers/session-factory.js"
import { createTelegramBotInfo } from "./helpers/telegram-bot-info.js"
import { telegramPayloadText } from "./helpers/telegram-payload.js"
import { house } from "./helpers/three-scene.js"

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
  live: boolean | "without-worker" | "with-read" = false,
  vmBackend: "qemu" | "native" = "qemu",
) {
  const owner = { userId: user.id, chatId: chat.id, topicId }
  const actor = { ...owner, topicId: topicId ?? null }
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
  policy.tools = live ? [...liveCanvasToolNames] : [threeProjectToolName]
  if (live === "with-read") policy.tools.push(readProjectToolName)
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
    build: vi.fn(
      async (
        _workspace?: string,
        _path?: string,
        _signal?: AbortSignal,
        _report?: unknown,
        includeSource = false,
      ) => ({
        ...images,
        ...(includeSource && {
          source: {
            projectPath: _path ?? "demo",
            files: [
              { path: "index.html", content: "<script type=module src='./src/main.js'></script>" },
              { path: "src/main.js", content: `// original code: ${source.text}` },
            ],
          },
        }),
        files: [
          {
            path: "index.html",
            bytes: Buffer.from("<!doctype html><script type=module src='./view.js'></script>"),
          },
          { path: "view.js", bytes: Buffer.from(`console.log('${source.text}')`) },
        ],
      }),
    ),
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
      ...(live !== "without-worker" && { projects: { store, worker } }),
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
  const canvasReceipt = (index = 0) => {
    const button = buttons.filter(({ data }) => data.startsWith("canvas:withdraw:"))[index]
    if (!button) throw new Error("Missing canvas notice")
    const id = scenes.canvasByMessage(actor, button.id)
    if (!id) throw new Error("Missing canvas receipt")
    expect(button.data).toBe(`canvas:withdraw:${id}`)
    expect(scenes.canvasDelivery(actor, id)).toBe(button.id)
    return { button, id }
  }
  let id = 500
  let sequence = 0
  const messages: Array<{ method: string; text: string; id: number; topic: unknown }> = []
  const receipt = { fail: false, failEdit: false, text: "" }
  const canvas = { sent: vi.fn(async (_markup: InlineKeyboardMarkup) => {}) }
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
    const button = markup?.inline_keyboard.at(-1)?.[0]
    if (
      method === "sendMessage" &&
      markup &&
      button &&
      "callback_data" in button &&
      button.callback_data.startsWith("canvas:withdraw:")
    ) {
      buttons.push({ data: button.callback_data, id: messageId })
      await canvas.sent(markup)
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
  const sendText = async (
    text: string,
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
        text,
        ...(reply
          ? {
              reply_to_message: {
                message_id: reply,
                chat,
                from: botInfo,
                date: 1,
                text:
                  messages.findLast((message) => message.id === reply)?.text ?? "Project notice",
                reply_to_message: undefined,
              },
            }
          : {}),
      },
    })
  }
  const send = (reply?: number, from?: User, thread?: number, ordinaryThread?: number) =>
    sendText(
      reply ? "Change my project" : "@test_bot Prepare my interactive project",
      reply,
      from,
      thread,
      ordinaryThread,
    )
  const offeredThreeTools = () =>
    pi.requests[0]?.tools
      .map((tool) => tool.function.name)
      .filter((name) => name.startsWith("threejs_"))
      .sort()
  const revoke = (tool: string) => {
    const { policy, revision } = control.snapshot()
    policy.tools = policy.tools.filter((name) => name !== tool)
    control.save(policy, revision, "7")
    control.applied(revision + 1, true)
  }
  const latest = (label: string) => {
    const message = messages.findLast(({ text }) => text.includes(label))
    if (!message) throw new Error("Missing answer")
    return message.id
  }
  const ordinaryAnswer = async () => {
    pi.enqueueAnswer("A torii marks the entrance.")
    await sendText("@test_bot What is a torii?")
    return latest("A torii marks the entrance.")
  }
  const createFromReply = (reply: number) =>
    sendText("Create a new public 3D shrine on a live canvas.", reply)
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
  const publish = async (reply?: number, previous = false, from: User = user) => {
    pi.enqueue(threeProjectToolName, previous ? { previous: true } : { path: "demo" }, false)
    pi.enqueueAnswer("Updated the project on your canvas.")
    await send(reply, from)
    return latest("Updated the project on your canvas.")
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
    actor,
    canvas,
    canvasReceipt,
    reopen,
    bot: telegram.bot,
    control,
    offeredThreeTools,
    revoke,
    store,
    owner,
    source,
    get,
    receipt,
    buttons,
    messages,
    worker,
    latest,
    ordinaryAnswer,
    createFromReply,
    failBuild,
    click,
    submit,
    publish,
    send,
    sendText,
  }
}

const blankCanvas = { revision: 1, status: "published", spec: { objects: [] } }

it("keeps the original canvas across scripted public requests and does not publish a code-only answer", async () => {
  const f = await setup(privateChat, undefined, true)
  const admission = { userId: user.id, liveCanvas: true as const }
  const submit = (text: string, sourceMessageId: number, replyToBotMessageId?: number) =>
    f.registry.submit(privateChat.id, text, {
      routing: "main",
      delivery: { mode: "default", sourceMessageId },
      sceneActor: { userId: user.id, topicId: null, hasReply: !!replyToBotMessageId },
      projectAdmission: { ...admission, replyToBotMessageId },
    })
  f.pi.enqueueAnswer("Here is the Three.js code sample.")
  await submit("只給我 Three.js 範例碼", 1000)
  expect(f.canvas.sent).not.toHaveBeenCalled()
  expect(f.worker.build).not.toHaveBeenCalled()
  f.pi.enqueue(openCanvasToolName, {}, false)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await submit("公開建立 3D 神社", 1001)
  const { id, button } = f.canvasReceipt()
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await submit("替原畫布加燈", 1002, button.id)
  expect(f.canvas.sent).toHaveBeenCalledOnce()
  expect(f.store.activeCanvasRelease(f.actor, id)?.revision).toBe(2)
})

it("offers public delivery by default and publishes a scripted 3D request in one turn", async () => {
  const f = await setup(forum, 42, true)
  f.pi.enqueue(openCanvasToolName, {}, false)
  f.pi.enqueue(threeProjectToolName, { path: "demo", stage: "final" }, false)
  f.pi.enqueueAnswer("")
  await f.sendText("@test_bot 用照片做貼圖，製作可以旋轉的 3D 展覽")

  const open = f.pi.requests[0]?.tools.find((tool) => tool.function.name === openCanvasToolName)
  expect(open?.function).toMatchObject({
    description: expect.stringContaining("Do not ask for separate publication permission"),
  })
  const { id } = f.canvasReceipt()
  expect(f.canvas.sent).toHaveBeenCalledOnce()
  expect(f.canvas.sent).toHaveBeenCalledBefore(f.worker.build)
  expect(f.store.activeCanvasRelease(f.actor, id)?.revision).toBe(1)
  expect(f.messages.filter(({ text }) => text === "作品已發布到原畫布。")).toHaveLength(1)
})

it("requires a project even for a simple house and rejects scene arguments before delivery", async () => {
  const f = await setup(forum, 42, true)
  f.pi.enqueue(openCanvasToolName, { scene: house })
  await f.registry.submit(forum.id, "Publish a simple 3D house on a live canvas.", {
    routing: "main",
    sceneActor: { userId: user.id, topicId: 42, hasReply: false },
    projectAdmission: { userId: user.id, topicId: 42, liveCanvas: true },
    delivery: { mode: "default", sourceMessageId: 1001 },
  })
  const request = f.pi.requests[0]
  expect(f.offeredThreeTools()).toEqual([
    "threejs_build_project",
    "threejs_open_canvas",
    "threejs_unpublish_scene",
  ])
  const open = request?.tools.find((tool) => tool.function.name === "threejs_open_canvas")
  expect(open?.function.parameters.properties).toEqual({})
  expect(open?.function.parameters.additionalProperties).toBe(false)
  expect(JSON.stringify(request?.tools)).toContain(
    "Use a Three.js project for every 3D work, even a single shape",
  )
  expect(JSON.stringify(request?.messages)).not.toContain(
    "Use a Three.js project for every 3D work",
  )
  expect(f.scenes.list({}).items).toHaveLength(0)
  expect(f.canvas.sent).not.toHaveBeenCalled()
  expect(f.worker.build).not.toHaveBeenCalled()
})

it.each(["native", "qemu"] as const)(
  "uses the %s chat workspace and requires creator confirmation",
  async (backend) => {
    const f = await setup(privateChat, undefined, false, backend)
    const confirmation = await f.submit()
    expect(f.offeredThreeTools()).toEqual([threeProjectToolName])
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
    const bind = vi.spyOn(f.scenes, "bindCanvas")
    let accept!: () => void
    const wait = new Promise<void>((resolve) => {
      accept = resolve
    })
    f.canvas.sent.mockImplementationOnce(() => wait)
    f.pi.enqueue(openCanvasToolName, {}, false)
    const work = f.publish()
    try {
      await vi.waitFor(() => expect(f.canvas.sent).toHaveBeenCalledOnce())
      const [pending] = f.scenes.list({}).items
      if (!pending) throw new Error("Missing canvas before delivery")
      expect(f.scenes.readOwned(f.actor, pending.id)).toMatchObject(blankCanvas)
      expect(f.scenes.canvasDelivery(f.actor, pending.id)).toBe("sending")
      const notice = f.messages.find(({ text }) => text.includes(`/three/${pending.id}`))
      expect(notice?.text).toContain("畫布一開始是空白的，第一版通過驗證後會自動顯示")
      const url = `${SUMIRE_ORIGIN}/three/${pending.id}`
      expect(f.canvas.sent).toHaveBeenCalledWith({
        inline_keyboard: [
          [
            { text: "開啟", url },
            { text: "下載", url: `${url}/download` },
          ],
          [{ text: "撤下畫布", callback_data: `canvas:withdraw:${pending.id}` }],
        ],
      })
      expect(notice?.text).toContain("所有隨附素材都會自動公開")
      expect(notice?.text).toContain("回覆這則訊息或我對這張畫布的後續答覆")
      expect(f.store.activeCanvasRelease(f.actor, pending.id)).toBeUndefined()
      expect(bind).not.toHaveBeenCalled()
      expect(f.worker.build).not.toHaveBeenCalled()
      expect(f.pi.requests).toHaveLength(1)
      expect(JSON.stringify(f.pi.requests[0]?.tools)).toContain(
        "call threejs_open_canvas with {} first",
      )
      expect(JSON.stringify(f.pi.requests[0]?.tools)).toContain("ALL bundled files")
    } finally {
      accept()
    }
    await work
    const { button: canvas, id } = f.canvasReceipt()
    expect(f.messages.filter((m) => m.id === canvas.id)).toEqual([
      expect.objectContaining({
        method: "sendMessage",
        text: expect.stringContaining(`${SUMIRE_ORIGIN}/three/${id}`),
        topic: thread,
      }),
    ])
    expect(f.canvas.sent).toHaveBeenCalledOnce()
    expect(JSON.stringify(f.pi.requests[1]?.messages)).toContain(
      "Build the work with threejs_build_project on this canvas",
    )
    const delivered = f.pi.requests[1]?.messages.at(-1)?.content
    expect(delivered).toContain(`${SUMIRE_ORIGIN}/three/${id}`)
    expect(delivered).toContain('"delivered":true')
    expect(bind).toHaveBeenCalledExactlyOnceWith(f.actor, id, canvas.id)
    expect(bind).toHaveBeenCalledBefore(f.worker.build)
    expect(f.worker.build).toHaveBeenCalledOnce()
    expect(f.scenes.readOwned(f.actor, id)).toMatchObject(blankCanvas)
    const project = f.store.target(f.owner, canvas.id)
    expect(project?.revision).toBe(1)
    const artifact = f.worker.build.mock.settledResults[0]
    if (artifact?.type !== "fulfilled") throw new Error("Missing worker output")
    expect(artifact.value.source).toBeUndefined()
    const release = f.store.activeCanvasRelease(f.actor, id)
    expect(release).toEqual({
      ...project,
      manifest: digest(makeManifest(artifact.value.files)),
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
    expect(f.scenes.publicCanvas(id)).toEqual({ owner: f.actor, revision: 1 })
    await f.click(canvas)
    expect(f.scenes.publicCanvas(id)).toBeUndefined()
    f.pi.enqueue(threeProjectToolName, { path: "demo" })
    await f.send(canvas.id)
    expect(f.worker.build).toHaveBeenCalledOnce()
    expect(f.scenes.readOwned(f.actor, id)).toMatchObject({ ...blankCanvas, status: "unpublished" })
    expect(f.store.activeCanvasRelease(f.actor, id)).toEqual(release)
  },
)

it.each(
  [privateChat, forum].flatMap((chat) =>
    ["default", "final", "checkpoint"].map((stage) => ({ chat, stage })),
  ),
)(
  "publishes a new $stage on the delivered canvas from an ordinary reply ($chat.type)",
  async ({ chat, stage }) => {
    const f = await setup(chat, chat === forum ? 42 : undefined, true)
    const reply = await f.ordinaryAnswer()
    expect(f.store.target(f.owner, reply)).toBeUndefined()
    expect(f.scenes.canvasByMessage(f.actor, reply)).toBeUndefined()
    const info = vi.spyOn(f.pi.logger, "info")
    f.pi.enqueue(openCanvasToolName, {}, false)
    f.pi.enqueue(
      threeProjectToolName,
      stage === "default" ? { path: "demo" } : { path: "demo", stage },
      false,
    )
    f.pi.enqueueAnswer("")
    await f.createFromReply(reply)

    const { id, button } = f.canvasReceipt()
    const events = info.mock.calls.map(([, fields]) => fields)
    expect(events).toContainEqual(
      expect.objectContaining({
        "event.name": "three.canvas.delivery",
        "three.step": "receipt",
        "operation.outcome": "delivered",
      }),
    )
    expect(f.canvas.sent).toHaveBeenCalledOnce()
    expect(f.worker.build).toHaveBeenCalledOnce()
    expect(events).toContainEqual(
      expect.objectContaining({
        "event.name": "three.project.delivery",
        "three.step": "publish",
        "operation.outcome": "completed",
      }),
    )
    const artifact = f.worker.build.mock.settledResults[0]
    if (artifact?.type !== "fulfilled") throw new Error("Missing worker output")
    const first = f.store.activeCanvasRelease(f.actor, id)
    expect(first).toMatchObject({
      revision: 1,
      manifest: digest(makeManifest(artifact.value.files)),
    })
    expect(f.buttons).toEqual([button])
    expect(
      f.messages.some(({ method }) => method === "sendPhoto" || method === "sendDocument"),
    ).toBe(false)
    expect(f.messages.map((m) => m.text).join("\n")).not.toMatch(
      /確認發布|預覽|https:\/\/[a-f0-9]{32}\./u,
    )
    expect(f.messages.filter(({ text }) => text === "作品已發布到原畫布。")).toHaveLength(
      stage === "checkpoint" ? 0 : 1,
    )
    if (stage !== "checkpoint") {
      await f.publish(button.id)
      expect(f.store.activeCanvasRelease(f.actor, id)).toMatchObject({
        projectId: first?.projectId,
        revision: 2,
      })
      expect(f.canvas.sent).toHaveBeenCalledOnce()
    }
  },
)

it("does not infer a project for an ordinary reply without a new canvas", async () => {
  const f = await setup(privateChat, undefined, true)
  const reply = await f.ordinaryAnswer()
  const info = vi.spyOn(f.pi.logger, "info")
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.createFromReply(reply)
  expect(info.mock.calls.map(([, fields]) => fields)).toContainEqual(
    expect.objectContaining({ "event.name": "three.project.attempt", "three.reason": "unlinked" }),
  )
  expect(f.canvas.sent).not.toHaveBeenCalled()
  expect(f.worker.build).not.toHaveBeenCalled()
})

it.each(["uncertain delivery", "withdrawal", "rollback"])(
  "does not start an ordinary reply build after %s",
  async (condition) => {
    const f = await setup(forum, 42, true)
    const reply = await f.ordinaryAnswer()
    if (condition === "uncertain delivery")
      f.canvas.sent.mockRejectedValueOnce(new Error("Lost receipt"))
    f.pi.enqueue(openCanvasToolName, {}, false)
    if (condition === "withdrawal") f.pi.enqueue(unpublishSceneToolName, {}, false)
    f.pi.enqueue(
      threeProjectToolName,
      condition === "rollback" ? { previous: true } : { path: "demo" },
    )
    await f.createFromReply(reply)
    expect(f.canvas.sent).toHaveBeenCalledOnce()
    expect(f.worker.build).not.toHaveBeenCalled()
    expect(f.worker.preview).not.toHaveBeenCalled()
    const [canvas] = f.scenes.list({}).items
    if (!canvas) throw new Error("Missing canvas")
    expect(f.scenes.canvasDelivery(f.actor, canvas.id)).toEqual(
      condition === "uncertain delivery" ? "sending" : expect.any(Number),
    )
    expect(f.scenes.publicCanvas(canvas.id) !== undefined).toBe(condition !== "withdrawal")
    expect(f.store.targetForCanvas(f.owner, canvas.id)).toBeUndefined()
  },
)

it("rechecks live grants before publishing a new project from an ordinary reply", async () => {
  const f = await setup(forum, 42, true)
  const reply = await f.ordinaryAnswer()
  const build = f.worker.build.getMockImplementation()
  if (!build) throw new Error("Missing build")
  f.worker.build.mockImplementationOnce(async () => {
    const allowed = f.control.allowsTool.bind(f.control)
    vi.spyOn(f.control, "allowsTool").mockImplementation(
      (chat, name, server) => name !== unpublishSceneToolName && allowed(chat, name, server),
    )
    return build()
  })
  f.pi.enqueue(openCanvasToolName, {}, false)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.createFromReply(reply)
  expect(f.worker.build).toHaveBeenCalledOnce()
  expect(f.store.targetForCanvas(f.owner, f.canvasReceipt().id)).toBeUndefined()
  expect(f.canvas.sent).toHaveBeenCalledOnce()
})

it("lets the creator confirm on a collaborator's follow-up and publish to the same canvas", async () => {
  const f = await setup(group, undefined, "with-read")
  await f.publish()
  const { id, button } = f.canvasReceipt()
  const original = f.store.activeCanvasRelease(f.actor, id)
  expect(original?.revision).toBe(1)

  f.pi.enqueueAnswer("Proposed changes")
  await f.sendText("Suggest an edit", button.id, other)
  f.pi.enqueue(readProjectToolName, {}, false)
  f.pi.enqueueAnswer("Please confirm the import")
  await f.sendText("Apply the changes", f.latest("Proposed changes"), other)
  const request = f.pi.requests.at(-1)
  expect(request?.messages.at(-1)?.content).toContain(`"canvasId":"${id}"`)
  const prompt = JSON.stringify(request?.messages)
  expect(prompt).toContain("requester is the collaborator")
  expect(prompt).toContain("reply directly to this answer")
  expect(f.worker.build).toHaveBeenCalledOnce()

  f.pi.enqueue(threeProjectToolName, { path: `/threejs/${id}` })
  await f.sendText("I confirm the import and edit", f.latest("Please confirm the import"), user)
  expect(JSON.stringify(f.pi.requests.at(-1)?.messages)).toContain("requester is the creator")
  expect(f.store.activeCanvasRelease(f.actor, id)).toMatchObject({
    projectId: original?.projectId,
    revision: 2,
  })
  expect(f.canvas.sent).toHaveBeenCalledOnce()
})

it("carries blank and failed canvas links through replies by different members and a restart", async () => {
  const f = await setup(forum, 42, true)
  f.pi.enqueue(openCanvasToolName, {}, false)
  f.pi.enqueueAnswer("A blank canvas.")
  await f.send()
  const { id, button } = f.canvasReceipt()
  f.pi.enqueueAnswer("What should change?")
  await f.send(button.id, other)
  const linked = f.latest("What should change?")
  expect(JSON.stringify(f.pi.requests.at(-1))).toContain(`/threejs/${id}`)
  const failure = await f.failBuild(linked)
  expect(f.worker.build).toHaveBeenCalledOnce()
  expect(f.store.targetForCanvas(f.owner, id)).toBeUndefined()

  // Another canvas with the same title must not affect selection.
  f.pi.enqueue(openCanvasToolName, {})
  await f.send()
  const second = f.canvasReceipt(1)
  const registry = await f.reopen()
  f.pi.enqueue(openCanvasToolName, {}, false)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  const retried = await liveRequest(registry, 7200, failure, other)
  const release = f.store.activeCanvasRelease(f.actor, id)
  expect(release?.revision).toBe(1)
  expect(retried).toMatchObject({
    projectPreview: {
      userId: other.id,
      projectId: release?.projectId,
      published: { canvasId: id, revision: 1, ownerId: user.id },
    },
  })
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  expect(await liveRequest(registry, 7202, f.latest("A blank canvas."), user)).toMatchObject({
    projectPreview: { projectId: release?.projectId, published: { canvasId: id, revision: 2 } },
  })
  expect(f.store.activeCanvasRelease(f.actor, second.id)).toBeUndefined()
  expect(f.canvas.sent).toHaveBeenCalledTimes(2)
})

it("reuses the blank canvas on a creator retry and keeps the last release on a failed edit", async () => {
  const f = await setup(forum, 42, true)
  f.pi.enqueue(openCanvasToolName, {}, false)
  const failed = await f.failBuild()
  const { id, button } = f.canvasReceipt()
  expect(f.scenes.readOwned(f.actor, id)).toMatchObject(blankCanvas)
  expect(f.store.targetForCanvas(f.owner, id)).toBeUndefined()
  expect(f.store.activeCanvasRelease(f.actor, id)).toBeUndefined()
  f.pi.enqueue(openCanvasToolName, {}, false)
  const answer = await f.publish(failed)
  expect(f.store.target(f.owner, button.id)?.revision).toBe(1)
  const release = f.store.activeCanvasRelease(f.actor, id)
  expect(release?.revision).toBe(1)
  await f.failBuild(answer)
  expect(f.store.activeCanvasRelease(f.actor, id)).toEqual(release)
  await f.publish(failed)
  expect(f.store.activeCanvasRelease(f.actor, id)).toEqual({ ...release, revision: 2 })
  expect(f.scenes.readOwned(f.actor, id)).toMatchObject(blankCanvas)
  expect(f.canvas.sent).toHaveBeenCalledOnce()
  expect(f.scenes.list({}).items).toHaveLength(1)
})

it("opens before a direct build and never re-sends after ambiguous Telegram delivery", async () => {
  const f = await setup(privateChat, undefined, true)
  const warn = vi.spyOn(f.pi.logger, "warn")
  f.canvas.sent.mockRejectedValueOnce(new Error("synthetic ambiguous send"))
  f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
  f.pi.enqueue(openCanvasToolName, {}, false)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.send()
  expect(f.canvas.sent).toHaveBeenCalledOnce()
  expect(f.worker.build).not.toHaveBeenCalled()
  const [row] = f.scenes.list({}).items
  if (!row) throw new Error("Missing claimed canvas")
  expect(f.scenes.canvasDelivery(f.actor, row.id)).toBe("sending")
  expect(f.scenes.readOwned(f.actor, row.id)).toMatchObject(blankCanvas)
  expect(f.store.targetForCanvas(f.owner, row.id)).toBeUndefined()
  const [button] = f.buttons
  if (!button) throw new Error("Missing ambiguous message")
  expect(f.scenes.canvasByMessage(f.actor, button.id)).toBeUndefined()
  const warnings = warn.mock.calls.map(([, fields]) => fields)
  expect(warnings).toContainEqual(
    expect.objectContaining({
      "event.name": "three.canvas.delivery",
      "three.step": "send",
      "operation.outcome": "error",
    }),
  )
  expect(JSON.stringify(warnings)).not.toContain("synthetic ambiguous send")
  await f.click(button, button.id, other)
  expect(f.scenes.publicCanvas(row.id)).toBeDefined()
  await f.click(button)
  expect(f.scenes.publicCanvas(row.id)).toBeUndefined()
})

it.each(["send", "storage"])(
  "does not fall back to the previous private chat canvas after a %s failure",
  async (failure) => {
    const f = await setup(privateChat, undefined, true)
    await f.publish()
    const { id } = f.canvasReceipt()
    const release = f.store.activeCanvasRelease(f.actor, id)
    expect(release?.revision).toBe(1)
    if (failure === "send") f.canvas.sent.mockRejectedValueOnce(new Error("missing response"))
    else
      vi.spyOn(f.scenes, "openCanvas").mockImplementationOnce(() => {
        throw new Error("store failed")
      })
    f.pi.enqueue(openCanvasToolName, {}, false)
    f.pi.enqueue(unpublishSceneToolName, {}, false)
    f.pi.enqueue(threeProjectToolName, { path: "demo" })
    await f.send()
    expect(f.worker.build).toHaveBeenCalledOnce()
    expect(f.scenes.publicCanvas(id)).toEqual({ owner: f.actor, revision: 1 })
    expect(f.store.activeCanvasRelease(f.actor, id)).toEqual(release)
  },
)

it("does not publish to a different canvas when replying to a project answer", async () => {
  const f = await setup(forum, 42, true)
  const first = await f.publish()
  const { id } = f.canvasReceipt()
  const release = f.store.activeCanvasRelease(f.actor, id)
  expect(release?.revision).toBe(1)
  f.pi.enqueue(openCanvasToolName, {}, false)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.send(first)
  const second = f.canvasReceipt(1)
  expect(second.id).not.toBe(id)
  expect(f.scenes.list({}).items).toHaveLength(2)
  expect(f.scenes.readOwned(f.actor, second.id)).toMatchObject(blankCanvas)
  expect(f.store.targetForCanvas(f.owner, second.id)).toBeUndefined()
  expect(f.worker.build).toHaveBeenCalledOnce()
  expect(f.store.activeCanvasRelease(f.actor, id)).toEqual(release)
  f.store.invalidateChat(forum.id)
  await f.publish(first)
  expect(f.store.activeCanvasRelease(f.actor, id)).toEqual({ ...release, revision: 2 })
  expect(f.store.activeCanvasRelease(f.actor, second.id)).toBeUndefined()
  expect(f.canvas.sent).toHaveBeenCalledTimes(2)
})

it("does not confuse a non-forum reply thread with a Telegram forum topic", async () => {
  const f = await setup(forum, undefined, true)
  f.pi.enqueue(openCanvasToolName, {}, false)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.send(undefined, user, undefined, 955)
  const { id, button } = f.canvasReceipt()
  expect(f.store.activeCanvasRelease(f.actor, id)?.revision).toBe(1)
  await f.click(button)
  expect(f.scenes.publicCanvas(id)).toBeUndefined()
})

it("reads the committed source, not workspace changes, through same-topic replies and rollback", async () => {
  const f = await setup(forum, 42, "with-read")
  const answer = await f.publish()
  expect(f.offeredThreeTools()).toContain(readProjectToolName)
  const { id, button } = f.canvasReceipt()
  const read = async (reply: number, args = {}, from: User = user, topic = 42) => {
    f.pi.enqueue(readProjectToolName, args)
    await f.send(reply, from, topic)
    return f.pi.requests.at(-1)?.messages.at(-1)?.content
  }
  f.source.text = "not published"
  expect(await read(button.id)).toContain('"projectPath":"demo"')
  expect(await read(answer, { path: "src/main.js", revision: 1 })).toContain(
    "original code: original",
  )
  expect(await read(button.id, { tree: "published", path: "index.html" })).toContain("./view.js")
  for (const reply of [button.id, answer]) {
    expect(await read(reply, { path: "src/main.js" }, other)).toContain("original code: original")
    expect(await read(reply, { path: "src/main.js" }, other, 43)).toContain(
      "Reply to the original public canvas",
    )
  }
  expect(f.worker.build).toHaveBeenCalledOnce()
  f.source.text = "updated"
  await f.publish(button.id)
  expect(await read(button.id, { path: "src/main.js", revision: 1 })).toContain("revision changed")
  expect(await read(answer, { path: "src/main.js" })).toContain("original code: updated")
  await f.publish(button.id, true)
  expect(await read(button.id, { path: "src/main.js", revision: 3 })).toContain(
    "original code: original",
  )
  expect(f.canvas.sent).toHaveBeenCalledOnce()
  await f.click(button)
  expect(f.scenes.publicCanvas(id)).toBeUndefined()
  expect(await read(answer, { path: "src/main.js" })).toContain(
    "Reply to the original public canvas",
  )
})

it("lets the creator inspect a published build without granting publication or workspace access", async () => {
  const f = await setup(forum, 42, "with-read")
  const { policy, revision } = f.control.snapshot()
  policy.tools = [readProjectToolName]
  f.control.save(policy, revision, "7")
  f.control.applied(revision + 1, true)
  const { id } = f.scenes.openCanvas(f.actor, "existing")
  f.scenes.claimCanvas(f.actor, id)
  f.scenes.bindCanvas(f.actor, id, 393)
  const artifact = await f.worker.build()
  f.store.publishCanvas(f.owner, undefined, "existing", artifact, id, f.scenes, () => {})
  f.pi.enqueue(readProjectToolName, { path: "view.js" })
  await f.send(393)
  expect(f.offeredThreeTools()).toEqual([readProjectToolName])
  const result = f.pi.requests.at(-1)?.messages.at(-1)?.content
  expect(result).toContain('"tree":"published"')
  expect(result).toContain("console.log('original')")
  expect(f.canvas.sent).not.toHaveBeenCalled()
})

it("reads a live checkpoint without changing its build slot or delivery", async () => {
  const f = await setup(privateChat, undefined, "with-read")
  f.pi.enqueue(threeProjectToolName, { path: "demo", stage: "checkpoint" }, false)
  f.pi.enqueue(readProjectToolName, { path: "index.html" }, false)
  await f.publish()
  const message = f.pi.requests[2]?.messages.at(-1)?.content
  expect(message).toContain('"stage":"checkpoint"')
  expect(message).toContain("./src/main.js")
  expect(f.store.activeCanvasRelease(f.actor, f.canvasReceipt().id)?.revision).toBe(2)
  expect(f.canvas.sent).toHaveBeenCalledOnce()
})

it("shares a blank canvas, edits and rollback in its topic without transferring ownership", async () => {
  const f = await setup(forum, 42, true)
  f.pi.enqueue(openCanvasToolName, {})
  await f.send()
  const { id, button: canvas } = f.canvasReceipt()
  expect(f.scenes.readOwned(f.actor, id)).toMatchObject(blankCanvas)
  expect(f.store.targetForCanvas(f.owner, id)).toBeUndefined()
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.send(canvas.id, user, 99)
  expect(f.worker.build).not.toHaveBeenCalled()
  const first = await f.publish(canvas.id, false, other)
  const release = f.store.activeCanvasRelease(f.actor, id)
  if (!release) throw new Error("Missing project")
  expect(release.revision).toBe(1)
  f.source.text = "edited"
  await f.publish(canvas.id)
  const edited = f.store.activeCanvasRelease(f.actor, id)
  expect(edited).toMatchObject({ projectId: release.projectId, revision: 2 })
  expect(edited?.manifest).not.toEqual(release.manifest)
  f.pi.enqueueAnswer("Which part?")
  await f.send(first)
  await f.publish(f.latest("Which part?"), true, other)
  expect(f.store.target({ ...f.owner, userId: other.id }, canvas.id)).toBeUndefined()
  expect(f.store.targetForCanvas({ ...f.owner, userId: other.id }, id)).toBeUndefined()
  await f.click(canvas, canvas.id, other)
  expect(f.scenes.publicCanvas(id)?.owner).toEqual(f.actor)
  expect(f.worker.preview).toHaveBeenCalledOnce()
  expect(f.store.activeCanvasRelease(f.actor, id)).toEqual({ ...release, revision: 3 })
  expect(f.store.target(f.owner, canvas.id)).toEqual({ projectId: release.projectId, revision: 3 })
  expect(f.scenes.readOwned(f.actor, id)).toMatchObject(blankCanvas)
  expect(f.canvas.sent).toHaveBeenCalledOnce()
  await f.click(canvas)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.send(canvas.id)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.send(first)
  expect(f.worker.build).toHaveBeenCalledTimes(2)
})

it.each(["reply", "url"])(
  "only lets the creator withdraw the canvas by %s in its original topic",
  async (via) => {
    const f = await setup(forum, 42, true)
    await f.publish()
    const { id, button } = f.canvasReceipt()
    const args = via === "url" ? { url: `${SUMIRE_ORIGIN}/three/${id}` } : {}
    const reply = via === "reply" ? button.id : undefined
    for (const [sender, topic] of [
      [other, 42],
      [user, 99],
    ] as const) {
      f.pi.enqueue(unpublishSceneToolName, args)
      await f.send(reply, sender, topic)
      expect(f.scenes.publicCanvas(id)).toEqual({ owner: f.actor, revision: 1 })
    }
    f.pi.enqueue(unpublishSceneToolName, args)
    await f.send(reply)
    expect(f.scenes.publicCanvas(id)).toBeUndefined()
    expect(f.scenes.readOwned(f.actor, id)?.status).toBe("unpublished")
    expect(f.store.targetForCanvas(f.owner, id)?.revision).toBe(1)
    expect(f.canvas.sent).toHaveBeenCalledOnce()
  },
)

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

it("cancels a build without withdrawing the canvas or saving a late worker result", async () => {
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
  const { id } = f.canvasReceipt()
  expect(f.scenes.readOwned(f.actor, id)).toMatchObject(blankCanvas)
  expect(f.store.targetForCanvas(f.owner, id)).toBeUndefined()
  expect(f.store.activeCanvasRelease(f.actor, id)).toBeUndefined()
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
    throw new Error("Three.js private draft limit reached")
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

it.each(["current", "withdrawn", "stale"])(
  "recovers a %s live receipt without preview delivery or replay",
  async (state) => {
    const f = await setup(forum, 42, true)
    const input = {
      routing: "main" as const,
      sceneActor: { userId: user.id, topicId: 42, hasReply: false },
      projectAdmission: { userId: user.id, topicId: 42, liveCanvas: true as const },
      delivery: { mode: "default" as const, sourceMessageId: 321, statusMessageId: 322 },
    }
    f.pi.enqueue(openCanvasToolName, {}, false)
    f.pi.enqueue(openCanvasToolName, {}, false)
    f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
    f.pi.enqueueAnswer("")
    const result = await f.registry.submit(forum.id, "Publish a simple 3D cube", input)
    const { id, button } = f.canvasReceipt()
    const first = f.store.activeCanvasRelease(f.actor, id)
    expect(first?.revision).toBe(1)
    expect(result).toMatchObject({
      kind: "completed",
      text: "作品已發布到原畫布。",
      projectPreview: { projectId: first?.projectId, published: { canvasId: id, revision: 1 } },
    })
    if (state === "stale") {
      f.source.text = "newer"
      await f.publish(button.id)
    }
    const registry = await f.reopen()
    if (state === "withdrawn") await f.click(button)
    const current = f.store.activeCanvasRelease(f.actor, id)
    expect(current).toMatchObject({
      projectId: first?.projectId,
      revision: state === "stale" ? 2 : 1,
    })
    const requests = f.pi.requests.length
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
      expect(f.messages.find((message) => message.id === 322)?.text).toContain(
        state === "current" ? "作品已發布到原畫布。" : "無法確認",
      ),
    )
    expect(f.buttons).toEqual([button])
    expect(
      f.messages.some(({ method }) => method === "sendPhoto" || method === "sendDocument"),
    ).toBe(false)
    expect(f.worker.build).toHaveBeenCalledTimes(state === "stale" ? 2 : 1)
    expect(f.pi.requests).toHaveLength(requests)
    expect(f.canvas.sent).toHaveBeenCalledOnce()
    expect(f.scenes.list({}).items).toHaveLength(1)
    expect(f.scenes.readOwned(f.actor, id)).toMatchObject({
      ...blankCanvas,
      status: state === "withdrawn" ? "unpublished" : "published",
    })
    expect(f.store.activeCanvasRelease(f.actor, id)).toEqual(current)
  },
)

const milestone = { path: "demo", stage: "checkpoint" }

it("continues an ordinary reply through two checkpoints and a final on the same canvas", async () => {
  const f = await setup(forum, 42, true)
  const reply = await f.ordinaryAnswer()
  const before = f.messages.length
  const publish = vi.spyOn(f.store, "publishCanvas")
  const build = f.worker.build.getMockImplementation()
  if (!build) throw new Error("Missing build")
  f.pi.enqueue(openCanvasToolName, {}, false)
  for (const stage of ["layout", "lights", "finished"]) {
    f.worker.build.mockImplementationOnce(async () => {
      f.source.text = stage
      return build()
    })
    f.pi.enqueue(threeProjectToolName, stage === "finished" ? { path: "demo" } : milestone, false)
  }
  f.pi.enqueueAnswer("")
  await f.createFromReply(reply)

  const { id } = f.canvasReceipt()
  const current = f.store.activeCanvasRelease(f.actor, id)
  if (!current) throw new Error("Missing final")
  expect(current.revision).toBe(3)
  expect(f.worker.build.mock.calls.map(([, path]) => path)).toEqual(["demo", "demo", "demo"])
  expect(publish.mock.calls.map(([, , , , canvas, , , stage]) => [canvas, stage])).toEqual([
    [id, "checkpoint"],
    [id, "checkpoint"],
    [id, "final"],
  ])
  expect(publish.mock.results.map((result) => result.value)).toEqual(
    [1, 2, 3].map((revision) => ({ projectId: current.projectId, revision })),
  )
  const tools = f.pi.requests
    .at(-1)
    ?.messages.filter((m) => m.role === "tool")
    .slice(-3)
  expect(tools?.map((m) => JSON.parse(String(m.content).split("\n")[0] ?? ""))).toMatchObject([
    { published: true, revision: 1, remainingCheckpoints: 1, nextAction: "continue" },
    { published: true, revision: 2, remainingCheckpoints: 0, nextAction: "continue" },
    { published: true, revision: 3, nextAction: "complete" },
  ])
  expect(f.canvas.sent).toHaveBeenCalledOnce()
  const messages = f.messages.slice(before)
  expect(
    messages.filter((m) => m.method === "sendMessage" || m.method === "sendRichMessage"),
  ).toHaveLength(2)
  expect(messages.filter((m) => m.text === "作品已發布到原畫布。")).toHaveLength(1)
})

it("retries an ordinary reply's failed first build on the original blank canvas", async () => {
  const f = await setup(forum, 42, true)
  const reply = await f.ordinaryAnswer()
  f.worker.build.mockRejectedValueOnce(new ThreeProjectWorkerError("timeout"))
  f.pi.enqueue(openCanvasToolName, {}, false)
  f.pi.enqueue(threeProjectToolName, milestone, false)
  f.pi.enqueueAnswer("Build stopped.")
  await f.createFromReply(reply)
  const { id } = f.canvasReceipt()
  expect(f.store.targetForCanvas(f.owner, id)).toBeUndefined()
  await f.publish(f.latest("Build stopped."))
  expect(f.store.activeCanvasRelease(f.actor, id)?.revision).toBe(1)
  expect(f.worker.build).toHaveBeenCalledTimes(2)
  expect(f.canvas.sent).toHaveBeenCalledOnce()
})

it("keeps the ordinary reply's checkpoint and its limits while retrying a failed final", async () => {
  const f = await setup(privateChat, undefined, true)
  const reply = await f.ordinaryAnswer()
  const build = f.worker.build.getMockImplementation()
  if (!build) throw new Error("Missing build")
  let revisionBeforeRetry: number | undefined
  f.worker.build
    .mockImplementationOnce(build)
    .mockImplementationOnce(build)
    .mockRejectedValueOnce(new ThreeProjectWorkerError("preview"))
    .mockImplementationOnce(async () => {
      revisionBeforeRetry = f.store.activeCanvasRelease(f.actor, f.canvasReceipt().id)?.revision
      return build()
    })
  f.pi.enqueue(openCanvasToolName, {}, false)
  for (const args of [
    milestone,
    { path: "other" },
    { previous: true },
    milestone,
    milestone,
    { path: "demo" },
    { path: "./demo" },
  ])
    f.pi.enqueue(threeProjectToolName, args, false)
  f.pi.enqueueAnswer("")
  await f.createFromReply(reply)
  expect(f.worker.build.mock.calls.map(([, path]) => path)).toEqual([
    "demo",
    "demo",
    "demo",
    "demo",
  ])
  expect(f.worker.preview).not.toHaveBeenCalled()
  expect(revisionBeforeRetry).toBe(2)
  expect(JSON.stringify(f.pi.requests.at(-1)?.messages)).toContain("checkpoint_limit")
  expect(f.store.activeCanvasRelease(f.actor, f.canvasReceipt().id)?.revision).toBe(3)
  expect(f.canvas.sent).toHaveBeenCalledOnce()
})

it("publishes two milestones and one final on the original canvas and rolls back only to the previous final", async () => {
  const f = await setup(forum, 42, true)
  const reply = await f.publish()
  const { button, id } = f.canvasReceipt()
  const first = f.store.activeCanvasRelease(f.actor, id)
  const before = f.messages.length
  const changes = ["composition", "details", "finished"]
  const original = f.worker.build.getMockImplementation()
  if (!original) throw new Error("Missing build")
  f.worker.build.mockImplementation(async () => {
    f.source.text = changes.shift() ?? "unexpected"
    return original()
  })
  const publish = vi.spyOn(f.store, "publishCanvas")
  for (const args of [
    milestone,
    milestone,
    milestone,
    { path: "demo", stage: "final" },
    { path: "demo" },
  ])
    f.pi.enqueue(threeProjectToolName, args, false)
  f.pi.enqueueAnswer("Finished.")
  await f.send(reply)
  expect(publish.mock.results.map((result) => result.value.revision)).toEqual([2, 3, 4])
  expect(
    f.messages
      .slice(before)
      .filter(({ method }) => method === "sendMessage" || method === "sendRichMessage"),
  ).toHaveLength(1)
  expect(f.worker.build).toHaveBeenCalledTimes(4)
  const messages = JSON.stringify(f.pi.requests.at(-1)?.messages)
  expect(messages).toContain("remainingCheckpoints")
  expect(messages).toContain("checkpoint_limit")
  expect(messages).toContain("finish_project")
  const last = f.store.activeCanvasRelease(f.actor, id)
  expect(last).toMatchObject({ projectId: first?.projectId, revision: 4 })
  expect(last?.manifest).not.toBe(first?.manifest)
  expect(f.canvas.sent).toHaveBeenCalledOnce()
  expect(f.buttons).toEqual([button])
  expect(f.messages.some((m) => m.method === "sendPhoto" || m.method === "sendDocument")).toBe(
    false,
  )
  await f.publish(button.id, true)
  expect(f.store.activeCanvasRelease(f.actor, id)).toMatchObject({ ...first, revision: 5 })
})

it("creates one project for the first checkpoint and pins its path and canvas until final", async () => {
  const f = await setup(privateChat, undefined, true)
  for (const args of [
    milestone,
    { path: "other" },
    { previous: true },
    { path: "./demo", stage: "final" },
  ])
    f.pi.enqueue(threeProjectToolName, args, false)
  f.pi.enqueueAnswer("")
  const result = await f.registry.submit(privateChat.id, "Publish", {
    routing: "main",
    delivery: { mode: "default", sourceMessageId: 800 },
    projectAdmission: { userId: user.id, liveCanvas: true },
    sceneActor: { userId: user.id, topicId: null, hasReply: false },
  })
  const { id } = f.canvasReceipt()
  expect(result).toMatchObject({
    kind: "completed",
    projectPreview: { published: { canvasId: id, revision: 2 } },
  })
  expect(f.store.activeCanvasRelease(f.actor, id)?.revision).toBe(2)
  expect(f.worker.build).toHaveBeenCalledTimes(2)
  expect(f.worker.preview).not.toHaveBeenCalled()
  expect(f.canvas.sent).toHaveBeenCalledOnce()
})

function liveRequest(
  registry: ChatSessionRegistry,
  sourceMessageId: number,
  reply?: number,
  from: User = user,
) {
  return registry.submit(forum.id, "Build on the live canvas", {
    routing: reply ? "reply" : "main",
    replyToMessageId: reply,
    sceneActor: { userId: from.id, topicId: 42, hasReply: !!reply },
    projectAdmission: {
      userId: from.id,
      topicId: 42,
      liveCanvas: true,
      replyToBotMessageId: reply,
    },
    delivery: {
      mode: "default",
      sourceMessageId,
      statusMessageId: sourceMessageId + 1,
      groupSender: { userId: from.id, topicId: 42 },
    },
  })
}

it("charges failed milestones, not malformed inputs, and allows a corrected final after exhaustion", async () => {
  const f = await setup(forum, 42, true)
  f.worker.build
    .mockRejectedValueOnce(new ThreeProjectWorkerError("timeout"))
    .mockRejectedValueOnce(new ThreeProjectWorkerError("build"))
    .mockRejectedValueOnce(new ThreeProjectWorkerError("preview"))
  for (const args of [
    { ...milestone, path: "../bad" },
    milestone,
    milestone,
    milestone,
    { path: "demo" },
    { path: "demo" },
  ])
    f.pi.enqueue(threeProjectToolName, args, false)
  f.pi.enqueueAnswer("")
  const result = await liveRequest(f.registry, 5001)
  const models = JSON.stringify(f.pi.requests.at(-1)?.messages)
  expect(models).toContain("checkpoint_limit")
  expect(models).toContain("did not render")
  expect(f.worker.build).toHaveBeenCalledTimes(4)
  expect(result).toMatchObject({ projectPreview: { published: { revision: 1 } } })
  expect(f.canvas.sent).toHaveBeenCalledOnce()
})

it("keeps a checkpoint visible after a failed final, without a completion receipt, and binds the reply", async () => {
  const f = await setup(forum, 42, true)
  const build = f.worker.build.getMockImplementation()
  if (!build) throw new Error("Missing worker")
  f.worker.build
    .mockImplementationOnce(build)
    .mockRejectedValueOnce(new ThreeProjectWorkerError("preview"))
  f.pi.enqueue(threeProjectToolName, milestone, false)
  f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
  f.pi.enqueueAnswer("The final failed.")
  await f.send()
  const { id } = f.canvasReceipt()
  const first = f.store.activeCanvasRelease(f.actor, id)
  expect(first?.revision).toBe(1)
  expect(f.messages.map((m) => m.text)).not.toContain("作品已發布到原畫布。")
  await f.publish(f.latest("The final failed."))
  expect(f.store.activeCanvasRelease(f.actor, id)).toMatchObject({
    projectId: first?.projectId,
    revision: 2,
  })
  expect(f.canvas.sent).toHaveBeenCalledOnce()
})

it.each(["cancel", "reset"] as const)(
  "does not publish a late final or remove the checkpoint on %s",
  async (action) => {
    const f = await setup(forum, 42, true)
    const build = f.worker.build.getMockImplementation()
    if (!build) throw new Error("Missing worker")
    f.worker.build
      .mockImplementationOnce(build)
      .mockImplementationOnce(async (_, _path, signal) => {
        if (!signal) throw new Error("Expected signal")
        await once(signal, "abort")
        return build()
      })
    f.pi.enqueue(threeProjectToolName, milestone, false)
    f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
    const pending = liveRequest(f.registry, 5010).catch(() => undefined)
    await vi.waitFor(() => expect(f.worker.build).toHaveBeenCalledTimes(2))
    const { id, button } = f.canvasReceipt()
    const checkpoint = f.store.activeCanvasRelease(f.actor, id)
    expect(checkpoint?.revision).toBe(1)
    await f.registry[action](forum.id)
    await pending
    expect(f.store.activeCanvasRelease(f.actor, id)).toEqual(checkpoint)
    expect(f.scenes.publicCanvas(id)).toBeDefined()
    f.pi.enqueue(threeProjectToolName, { path: "demo" })
    expect(
      await liveRequest(f.registry, 5012, action === "cancel" ? 5011 : button.id),
    ).toMatchObject({
      projectPreview: { projectId: checkpoint?.projectId, published: { revision: 2 } },
    })
  },
)

it("resolves a live retry to its first checkpoint even when an older fork finishes later", async () => {
  const f = await setup(forum, 42, true)
  const failure = await f.failBuild()
  const { id } = f.canvasReceipt()
  const build = f.worker.build.getMockImplementation()
  if (!build) throw new Error("Missing worker")
  let finish!: () => void
  const gate = new Promise<void>((resolve) => {
    finish = resolve
  })
  f.worker.build.mockImplementationOnce(async () => {
    await gate
    return build()
  })
  f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
  const stale = liveRequest(f.registry, 5020, failure)
  try {
    await vi.waitFor(() => expect(f.worker.build).toHaveBeenCalledTimes(2))
    f.pi.enqueue(threeProjectToolName, milestone)
    const first = await liveRequest(f.registry, 5022, failure)
    expect(first).not.toHaveProperty("projectPreview")
    expect(f.store.activeCanvasRelease(f.actor, id)?.revision).toBe(1)
  } finally {
    f.pi.enqueueAnswer()
    finish()
  }
  expect(await stale).not.toHaveProperty("projectPreview")
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  expect(await liveRequest(f.registry, 5024, failure)).toMatchObject({
    projectPreview: { published: { canvasId: id, revision: 2 } },
  })
  expect(f.canvas.sent).toHaveBeenCalledOnce()
})

it.each(["checkpoint", "final"] as const)(
  "recovers a committed %s after the public switch but before the durable receipt",
  async (stage) => {
    const f = await setup(forum, 42, true)
    const publish = f.store.publishCanvas.bind(f.store)
    vi.spyOn(f.store, "publishCanvas").mockImplementationOnce((...args) => {
      publish(...args)
      throw new Error("Synthetic interruption after publication")
    })
    // The process stops before it can read the receipt in this turn.
    vi.spyOn(f.store, "canvasReceipt").mockImplementationOnce(() => {
      throw new Error("Interrupted")
    })
    f.pi.enqueue(threeProjectToolName, { path: "demo", stage }, false)
    f.pi.enqueueAnswer("")
    await liveRequest(f.registry, 5030)
    const { id } = f.canvasReceipt()
    const first = f.store.activeCanvasRelease(f.actor, id)
    expect(first?.revision).toBe(1)
    const registry = await f.reopen()
    const deliver = vi.fn(async () => true)
    await registry.recover([forum.id], deliver)
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledOnce())
    const delivered = JSON.stringify(deliver.mock.calls)
    expect(delivered.includes("作品已發布到原畫布。")).toBe(stage === "final")
    expect(delivered.includes("projectPreview")).toBe(stage === "final")
    expect(f.worker.build).toHaveBeenCalledOnce()
    expect(f.store.publishCanvas).toHaveBeenCalledOnce()
    expect(f.store.activeCanvasRelease(f.actor, id)).toEqual(first)
  },
)

it("recovers a collaborator's committed release and Telegram reply without replay or ownership transfer", async () => {
  const f = await setup(forum, 42, true)
  const answer = await f.publish()
  const { id } = f.canvasReceipt()
  const first = f.store.activeCanvasRelease(f.actor, id)
  const publish = f.store.publishCanvas.bind(f.store)
  vi.spyOn(f.store, "publishCanvas").mockImplementationOnce((...args) => {
    publish(...args)
    throw new Error("Lost store response")
  })
  vi.spyOn(f.store, "canvasReceipt").mockImplementationOnce(() => {
    throw new Error("Interrupted before recovery")
  })
  f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
  f.pi.enqueueAnswer("")
  await liveRequest(f.registry, 7100, answer, other)
  expect(f.store.activeCanvasRelease(f.actor, id)).toMatchObject({
    projectId: first?.projectId,
    revision: 2,
  })
  const registry = await f.reopen()
  const delivery = createTelegramDelivery(
    {
      isConfigured: false,
      publish: async () => {
        throw new Error("Unexpected post")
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
    expect(f.messages.find((m) => m.id === 7101)?.text).toContain("作品已發布到原畫布。"),
  )
  expect(f.store.publishCanvas).toHaveBeenCalledOnce()
  expect(f.worker.build).toHaveBeenCalledTimes(2)
  expect(f.store.targetForCanvas({ ...f.owner, userId: other.id }, id)).toBeUndefined()
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  expect(await liveRequest(registry, 7102, 7101)).toMatchObject({
    projectPreview: { projectId: first?.projectId, published: { canvasId: id, revision: 3 } },
  })
  expect(f.canvas.sent).toHaveBeenCalledOnce()
})

it("does not admit a checkpoint for an old standalone request even when live tools are now enabled", async () => {
  const f = await setup(forum, 42, true)
  f.pi.enqueue(threeProjectToolName, milestone)
  const result = await f.registry.submit(forum.id, "Build", {
    routing: "main",
    projectAdmission: { userId: user.id, topicId: 42 },
    delivery: { mode: "default", sourceMessageId: 5050 },
  })
  expect(result).not.toHaveProperty("projectPreview")
  expect(f.worker.build).not.toHaveBeenCalled()
  expect(f.canvas.sent).not.toHaveBeenCalled()
})

it("does not rebase a lost checkpoint receipt over a newer public edit", async () => {
  const f = await setup(forum, 42, true)
  const reply = await f.publish()
  const { id } = f.canvasReceipt()
  const publish = f.store.publishCanvas.bind(f.store)
  vi.spyOn(f.store, "publishCanvas").mockImplementationOnce((...args) => {
    const checkpoint = publish(...args)
    const [owner, , , artifact, canvas, scenes, authorize] = args
    publish(owner, checkpoint, "newer-reply", artifact, canvas, scenes, authorize)
    throw new Error("Lost acknowledgement of the earlier checkpoint")
  })
  f.pi.enqueue(threeProjectToolName, milestone, false)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  await f.send(reply)
  expect(f.store.activeCanvasRelease(f.actor, id)?.revision).toBe(3)
  expect(f.worker.build).toHaveBeenCalledTimes(2)
})

it.each(["checkpoint", "final"] as const)(
  "binds a committed %s before normal Telegram acknowledgement even when the store response is lost",
  async (stage) => {
    const f = await setup(forum, 42, true)
    const publish = f.store.publishCanvas.bind(f.store)
    vi.spyOn(f.store, "publishCanvas").mockImplementationOnce((...args) => {
      publish(...args)
      throw new Error("Lost store response")
    })
    f.pi.enqueue(threeProjectToolName, { path: "demo", stage }, false)
    f.pi.enqueueAnswer("The canvas changed.")
    await f.send()
    const { id } = f.canvasReceipt()
    const first = f.store.activeCanvasRelease(f.actor, id)
    expect(first?.revision).toBe(1)
    await f.publish(f.latest("The canvas changed."))
    expect(f.store.activeCanvasRelease(f.actor, id)).toMatchObject({
      projectId: first?.projectId,
      revision: 2,
    })
    expect(f.canvas.sent).toHaveBeenCalledOnce()
  },
)

it("resolves an earlier failed-build reply after a direct canvas checkpoint", async () => {
  const f = await setup(forum, 42, true)
  const failure = await f.failBuild()
  const { id, button } = f.canvasReceipt()
  f.pi.enqueue(threeProjectToolName, milestone)
  await f.send(button.id)
  const first = f.store.activeCanvasRelease(f.actor, id)
  expect(first?.revision).toBe(1)
  await f.publish(failure)
  expect(f.store.activeCanvasRelease(f.actor, id)).toMatchObject({
    projectId: first?.projectId,
    revision: 2,
  })
  expect(f.canvas.sent).toHaveBeenCalledOnce()
})

it.each(["direct", "ordinary reply"])(
  "pins the successful checkpoint revision instead of rebasing a final onto a newer reply (%s)",
  async (source) => {
    const f = await setup(forum, 42, true)
    const reply = source === "ordinary reply" ? await f.ordinaryAnswer() : undefined
    if (reply) f.pi.enqueue(openCanvasToolName, {}, false)
    const publish = f.store.publishCanvas.bind(f.store)
    vi.spyOn(f.store, "publishCanvas").mockImplementationOnce((...args) => {
      const checkpoint = publish(...args)
      const [owner, , , artifact, canvas, scenes, authorize] = args
      publish(owner, checkpoint, "other-reply", artifact, canvas, scenes, authorize)
      return checkpoint
    })
    f.pi.enqueue(threeProjectToolName, milestone, false)
    f.pi.enqueue(threeProjectToolName, { path: "demo" })
    if (reply) await f.createFromReply(reply)
    else expect(await liveRequest(f.registry, 5070)).not.toHaveProperty("projectPreview")
    expect(f.worker.build).toHaveBeenCalledOnce()
    expect(f.store.activeCanvasRelease(f.actor, f.canvasReceipt().id)?.revision).toBe(2)
  },
)

it("recovers an interrupted checkpoint in the same topic without reporting or replaying a final", async () => {
  const f = await setup(forum, 42, true)
  f.pi.enqueue(threeProjectToolName, milestone, false)
  f.pi.enqueueFailure()
  expect(await liveRequest(f.registry, 5080)).toMatchObject({ kind: "no_response" })
  const { id } = f.canvasReceipt()
  const registry = await f.reopen()
  const delivery = createTelegramDelivery(
    {
      isConfigured: false,
      publish: async () => {
        throw new Error("Unexpected post")
      },
    },
    f.pi.logger,
  )
  await recoverTelegramResponses(f.bot, registry, delivery, [forum.id], f.pi.logger, {
    store: f.store,
    scenes: f.scenes,
    authorize: (owner) => assertThreeProjectAccess(f.control, owner),
  })
  await vi.waitFor(() => expect(f.messages.some((m) => m.id === 5081)).toBe(true))
  expect(f.messages.map((m) => m.text)).not.toContain("作品已發布到原畫布。")
  expect(f.worker.build).toHaveBeenCalledOnce()
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  expect(await liveRequest(registry, 5082, 5081, other)).toMatchObject({
    projectPreview: { published: { canvasId: id, revision: 2 } },
  })
  expect(f.canvas.sent).toHaveBeenCalledOnce()
})

it("does not let a stale reply build overwrite a newer live edit", async () => {
  const f = await setup(forum, 42, true)
  const reply = await f.publish()
  const { id, button } = f.canvasReceipt()
  const first = f.store.activeCanvasRelease(f.actor, id)
  if (!first) throw new Error("Missing initial release")
  const build = f.worker.build.getMockImplementation()
  if (!build) throw new Error("Missing worker")
  let finish!: () => void
  const gate = new Promise<void>((resolve) => {
    finish = resolve
  })
  f.worker.build.mockImplementationOnce(async () => {
    const stale = await build()
    await gate
    return stale
  })
  f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
  const slow = f.send(reply)
  try {
    await vi.waitFor(() => expect(f.worker.build).toHaveBeenCalledTimes(2))
    f.source.text = "newer edit"
    await f.publish(reply)
  } finally {
    f.pi.enqueueAnswer("The edit was superseded.")
    finish()
  }
  await slow
  const release = f.store.activeCanvasRelease(f.actor, id)
  expect(release).toMatchObject({ projectId: first.projectId, revision: 2 })
  expect(release?.manifest).not.toBe(first.manifest)
  expect(f.buttons).toEqual([button])
})

it.each(["withdraw", ...liveCanvasToolNames])(
  "keeps the current release when a live edit loses access during build: %s",
  async (change) => {
    const f = await setup(forum, 42, true)
    const reply = await f.publish()
    const { button: canvas, id: canvasId } = f.canvasReceipt()
    const release = f.store.activeCanvasRelease(f.actor, canvasId)
    expect(release?.revision).toBe(1)
    const build = f.worker.build.getMockImplementation()
    if (!build) throw new Error("Missing worker")
    f.worker.build.mockImplementationOnce(async () => {
      if (change === "withdraw") f.scenes.unpublish(f.actor, canvasId, "withdraw")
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
    expect(f.store.activeCanvasRelease(f.actor, canvasId)).toEqual(release)
    expect(f.scenes.readOwned(f.actor, canvasId)?.status).toBe(
      change === "withdraw" ? "unpublished" : "published",
    )
    expect(f.buttons).toEqual([canvas])
    expect(
      f.messages.some(({ method }) => method === "sendPhoto" || method === "sendDocument"),
    ).toBe(false)
    expect(JSON.stringify(f.messages)).not.toContain(`${release?.projectId}.sumire.example.test`)
  },
)

it.each([openCanvasToolName, unpublishSceneToolName])(
  "does not turn a live retry into a standalone project after losing %s",
  async (grant) => {
    const f = await setup(forum, 42, true)
    const failed = await f.failBuild()
    const registry = await f.reopen()
    const allowed = f.control.allowsTool.bind(f.control)
    vi.spyOn(f.control, "allowsTool").mockImplementation(
      (chat, name, server) => name !== grant && allowed(chat, name, server),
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
    const { id } = f.canvasReceipt()
    expect(f.scenes.readOwned(f.actor, id)).toMatchObject(blankCanvas)
    expect(f.store.targetForCanvas(f.owner, id)).toBeUndefined()
    expect(f.worker.build).toHaveBeenCalledOnce()
    expect(f.canvas.sent).toHaveBeenCalledOnce()
  },
)

it.each(["worker", ...liveCanvasToolNames])(
  "does not offer or open a live canvas without %s",
  async (missing) => {
    const f = await setup(group, undefined, missing === "worker" ? "without-worker" : true)
    if (missing !== "worker") f.revoke(missing)
    if (missing === "worker" || missing === threeProjectToolName) {
      f.pi.enqueueAnswer()
      await f.send()
      expect(f.offeredThreeTools()).toEqual(["threejs_unpublish_scene"])
      expect(f.worker.build).not.toHaveBeenCalled()
    } else {
      const confirmation = await f.submit()
      expect(f.worker.build).toHaveBeenCalledOnce()
      expect(f.store.target(f.owner, confirmation.id)?.revision).toBe(0)
      expect(f.offeredThreeTools()).toEqual(
        missing === openCanvasToolName
          ? [threeProjectToolName, "threejs_unpublish_scene"]
          : [threeProjectToolName],
      )
    }
    expect(JSON.stringify(f.pi.requests[0]?.tools)).not.toContain(
      "call threejs_open_canvas with {} first",
    )
    expect(f.canvas.sent).not.toHaveBeenCalled()
    expect(f.scenes.list({}).items).toHaveLength(0)
  },
)

it.each([
  { userId: other.id, topicId: 42 },
  { userId: user.id, topicId: 43 },
])("rejects mismatched canvas and project admissions ($userId, $topicId)", async (project) => {
  const f = await setup(forum, 42, true)
  f.pi.enqueue(openCanvasToolName, {}, false)
  f.pi.enqueue(threeProjectToolName, { path: "demo" })
  const result = await f.registry.submit(forum.id, "Publish a project", {
    routing: "main",
    sceneActor: { userId: user.id, topicId: 42, hasReply: false },
    projectAdmission: { ...project, liveCanvas: true },
    delivery: { mode: "default", sourceMessageId: 1001 },
  })
  expect(result).not.toHaveProperty("projectPreview")
  expect(f.canvas.sent).not.toHaveBeenCalled()
  expect(f.scenes.list({}).items).toHaveLength(0)
  expect(f.worker.build).not.toHaveBeenCalled()
})

it.each(liveCanvasToolNames)(
  "rechecks %s after Telegram accepts the canvas link",
  async (grant) => {
    const f = await setup(group, undefined, true)
    f.canvas.sent.mockImplementationOnce(async () => f.revoke(grant))
    const warnings = vi.spyOn(f.pi.logger, "info")
    f.pi.enqueue(openCanvasToolName, {}, false)
    await f.send()
    const { id } = f.canvasReceipt()
    expect(f.scenes.readOwned(f.actor, id)).toMatchObject(blankCanvas)
    expect(f.store.targetForCanvas(f.owner, id)).toBeUndefined()
    expect(f.worker.build).not.toHaveBeenCalled()
    expect(warnings.mock.calls.map(([, entry]) => entry)).toContainEqual(
      expect.objectContaining({
        "event.name": "three.canvas.delivery",
        "three.step": "receipt",
        "operation.outcome": "rejected",
        "three.reason": "permission_denied",
      }),
    )
  },
)

it("correlates canvas and project events without logging source, links or identifiers", async () => {
  const f = await setup(group, undefined, true)
  const info = vi.spyOn(f.pi.logger, "info")
  const warn = vi.spyOn(f.pi.logger, "warn")
  f.source.text = "private fixture source"
  f.pi.enqueue(openCanvasToolName, {}, false)
  f.worker.build.mockRejectedValueOnce(
    new ThreeProjectWorkerError("asset", "model", "not_in_manifest"),
  )
  f.pi.enqueue(threeProjectToolName, { path: "demo" }, false)
  await f.publish()
  expect(JSON.stringify(f.pi.requests.at(-1)?.messages)).toContain("model (not_in_manifest)")
  const { id } = f.canvasReceipt()
  const release = f.store.activeCanvasRelease(f.actor, id)
  if (!release) throw new Error("Missing project release")
  const events = [...info.mock.calls, ...warn.mock.calls]
    .map(([, fields]) => fields as Record<string, unknown>)
    .filter((fields) => String(fields?.["event.name"]).startsWith("three."))
  expect(events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        "event.name": "three.canvas.delivery",
        "three.step": "receipt",
        "operation.outcome": "delivered",
      }),
      expect.objectContaining({ "event.name": "three.project.attempt", "three.reason": "asset" }),
      expect.objectContaining({
        "event.name": "three.project.delivery",
        "three.step": "publish",
        "operation.outcome": "completed",
      }),
    ]),
  )
  const linked = events.filter((event) => !String(event["event.name"]).startsWith("three.worker."))
  expect(new Set(linked.map((event) => event["pi.request_id"])).size).toBe(1)
  expect(linked[0]?.["pi.request_id"]).toEqual(expect.any(String))
  for (const value of [
    f.source.text,
    SUMIRE_ORIGIN,
    "demo",
    "telegram.chat_id",
    "canvas:withdraw:",
    id,
    release.projectId,
    release.manifest,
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
    if (live) {
      const { id } = f.canvasReceipt()
      expect(f.scenes.readOwned(f.actor, id)).toMatchObject(blankCanvas)
      expect(f.store.activeCanvasRelease(f.actor, id)).toBeUndefined()
    }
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
