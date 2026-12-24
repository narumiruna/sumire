import { mkdir, writeFile } from "node:fs/promises"
import { request } from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import type { Transformer } from "grammy"
import type { Message, Update } from "grammy/types"
import { afterEach, expect, it, vi } from "vitest"
import { McpAdmin } from "../src/admin/mcp.js"
import { ProviderAdmin } from "../src/admin/providers.js"
import { createAdminServer } from "../src/admin/server.js"
import { threeSceneToolNames } from "../src/agent/durable/three-scenes.js"
import { ChatSessionRegistry, type SubmissionOptions } from "../src/agent/session-registry.js"
import { SceneStore } from "../src/scenes/store.js"
import { createTelegramAgentBot } from "../src/telegram/bot.js"
import { TestAdminStore } from "./helpers/admin-store.js"
import { createPiFixture } from "./helpers/pi-fixture.js"
import { createTestSessionFactory } from "./helpers/session-factory.js"
import { createTelegramBotInfo } from "./helpers/telegram-bot-info.js"
import { telegramPayloadText } from "./helpers/telegram-payload.js"

const origin = "https://scenes.example.test"
const house = {
  title: "House",
  description: "A white house with a red gable roof.",
  background: "#ccddee",
  camera: { position: [5, 4, 6], target: [0, 1, 0] },
  objects: [
    { shape: "box", position: [0, 1, 0], size: [2, 2, 2], color: "#ffffff" },
    { shape: "roof", position: [0, 2.5, 0], size: [2.2, 1, 2.2], color: "#cc0000" },
  ],
}
const blueHouse = {
  ...house,
  description: "A white house with a blue gable roof.",
  objects: house.objects.map((item) =>
    item.shape === "roof" ? { ...item, color: "#0000ff" } : item,
  ),
}
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function setup() {
  const pi = await createPiFixture()
  cleanups.push(() => pi.cleanup())
  const control = new TestAdminStore(path.join(pi.root, "admin.sqlite"), new Set([-100, 123]), 7)
  cleanups.push(() => control.close())
  const sceneFile = path.join(pi.root, "artifacts", "scenes.sqlite")
  let now = 1_700_000_000_000
  let scenes = new SceneStore(sceneFile, () => now)
  cleanups.push(() => scenes.close())
  const admin = {
    ...pi.settings.admin,
    origin,
    host: "127.0.0.1",
    port: 0,
    assets: path.join(pi.root, "assets"),
  }
  await mkdir(admin.assets)
  await writeFile(
    path.join(admin.assets, "three.html"),
    "<!doctype html><main>Sumire 3D viewer</main>",
  )
  const policy = control.snapshot().policy
  policy.tools = [...threeSceneToolNames]
  policy.models = ["openai/gpt-6.1-sol"]
  policy.model = "openai/gpt-6.1-sol"
  control.save(policy, 1, "7")
  control.applied(2, true)
  const open = async () => {
    const mcp = new McpAdmin(control, pi.settings.botWorkdir)
    const factory = await createTestSessionFactory(
      { ...pi.settings, admin },
      pi.logger,
      undefined,
      pi.modelRuntime,
      { store: control, mcp, scenes },
    )
    const registry = new ChatSessionRegistry(
      factory.create,
      pi.settings.botSessionLogDir,
      pi.logger,
      {
        control,
        replyTreeEnabled: true,
      },
    )
    const http = createAdminServer(admin, {
      store: control,
      mcp,
      scenes,
      providers: new ProviderAdmin(pi.modelRuntime, control),
      apply: async () => {},
      tools: () => [...threeSceneToolNames],
    })
    await http.start()
    return { registry, http }
  }
  let services = await open()
  const stop = async () => {
    await services.registry.dispose()
    await services.http.stop()
  }
  cleanups.push(stop)
  const call = (resource: string, method = "GET", input?: unknown, signedIn = false) => {
    const session = signedIn ? control.createSession("7") : undefined
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: (services.http.server.address() as AddressInfo).port,
          path: resource,
          method,
          headers: {
            host: new URL(origin).host,
            ...(session
              ? {
                  cookie: `__Host-sumire-session=${session.value}`,
                  origin,
                  "x-csrf-token": session.csrf,
                }
              : {}),
            ...(input === undefined ? {} : { "content-type": "application/json" }),
          },
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on("data", (chunk) => chunks.push(Buffer.from(chunk)))
          res.on("error", reject)
          res.on("end", () =>
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }),
          )
        },
      )
      req.on("error", reject)
      req.end(input === undefined ? undefined : JSON.stringify(input))
    })
  }
  const lastOutput = () => {
    const tool = pi.requests.at(-1)?.messages.findLast((message) => message.role === "tool")
    return typeof tool?.content === "string" ? tool.content : JSON.stringify(tool?.content ?? "")
  }
  const tool = (name: string, args: unknown) => {
    pi.enqueue(name, args, false)
    pi.enqueueAnswer(({ messages }) => {
      const output = messages.findLast((item) => item.role === "tool")?.content
      const match = /https:\/\/scenes\.example\.test\/three\/[0-9a-f]{32}/.exec(
        typeof output === "string" ? output : JSON.stringify(output ?? ""),
      )
      return match ? `Scene ready: ${match[0]}` : "The requested scene action did not succeed."
    })
  }
  return {
    pi,
    control,
    call,
    tool,
    lastOutput,
    get registry() {
      return services.registry
    },
    get scenes() {
      return scenes
    },
    async restart() {
      await stop()
      scenes.close()
      now += 20 * 365 * 24 * 3600 * 1000
      scenes = new SceneStore(sceneFile, () => now)
      services = await open()
    },
  }
}

const chat = { id: -100, type: "supergroup", title: "Offline scenes" } satisfies Message["chat"]
const botInfo = createTelegramBotInfo()

function message(id: number, text: string, reply?: number): Update {
  return {
    update_id: id,
    message: {
      message_id: id,
      date: 1_700_000_000,
      text,
      chat,
      from: { id: 7, is_bot: false, first_name: "Creator" },
      ...(reply === undefined
        ? {}
        : {
            reply_to_message: {
              message_id: reply,
              date: 1_700_000_000,
              chat,
              from: botInfo,
              text: "An existing scene",
              reply_to_message: undefined,
            },
          }),
    },
  }
}

it("publishes from real Telegram routing, updates the same link by reply, survives reset and restart, and restores publication", async () => {
  const f = await setup()
  const telegram = createTelegramAgentBot(
    { ...f.pi.settings, botToken: "offline-test-token" },
    f.registry,
    f.pi.logger,
    {
      control: f.control,
      botInfo,
    },
  )
  const delivered: Array<{ id: number; text: string }> = []
  let messageId = 500
  const transport: Transformer = async (_previous, _method, payload) => {
    const data = payload as Record<string, unknown>
    const id = typeof data.message_id === "number" ? data.message_id : messageId++
    const text = telegramPayloadText(payload) ?? ""
    delivered.push({ id, text })
    return {
      ok: true,
      result: {
        message_id: id,
        chat,
        date: 1_700_000_000,
        text,
        rich_message: { blocks: [{ type: "paragraph", text }] },
      },
    } as never
  }
  telegram.bot.api.config.use(transport)
  f.tool("create_three_scene", { scene: house })
  await telegram.bot.handleUpdate(message(10, "@test_bot draw a 3D house"))
  expect(f.lastOutput()).toContain("Anyone with the permanent URL")
  const [record] = f.scenes.list({}).items
  if (!record) throw new Error("Scene was not published")
  const resource = `/three/${record.id}`
  const first = delivered.findLast((item) => item.text.includes(`${origin}${resource}`))
  expect(first).toBeDefined()
  expect(await f.call(resource)).toMatchObject({
    status: 200,
    body: expect.stringContaining("3D viewer"),
  })
  expect(JSON.parse((await f.call(`${resource}/data`)).body)).toEqual(house)

  f.pi.enqueueAnswer("Which part should I change?")
  await telegram.bot.handleUpdate(message(11, "Can we change the house?", first?.id))
  const followUp = delivered.findLast((item) => item.text.includes("Which part"))
  expect(followUp).toBeDefined()
  f.pi.enqueueAnswer("What color should the roof be?")
  await telegram.bot.handleUpdate(message(12, "The roof", followUp?.id))
  const tail = delivered.findLast((item) => item.text.includes("What color"))
  expect(tail).toBeDefined()
  f.pi.enqueue("read_three_scene", {}, false)
  f.tool("update_three_scene", { scene: blueHouse, expectedRevision: 1 })
  await telegram.bot.handleUpdate(message(13, "Make the roof blue", tail?.id))
  expect(f.lastOutput()).toContain(`${origin}${resource}`)
  expect(JSON.parse((await f.call(`${resource}/data`)).body)).toEqual(blueHouse)
  expect(f.scenes.list({}).items).toHaveLength(1)

  await f.restart()
  await f.registry.reset(-100)
  expect(JSON.parse((await f.call(`${resource}/data`)).body)).toEqual(blueHouse)
  const visibility = `/api/three-scenes/${record.id}/visibility`
  const hidden = await f.call(
    visibility,
    "PUT",
    { status: "unpublished", expectedVisibilityRevision: 1 },
    true,
  )
  expect(hidden.status).toBe(200)
  expect(await f.call(resource)).toMatchObject({ status: 404 })
  expect(await f.call(`${resource}/data`)).toMatchObject({ status: 404 })
  const restored = await f.call(
    visibility,
    "PUT",
    { status: "published", expectedVisibilityRevision: 2 },
    true,
  )
  expect(restored.status).toBe(200)
  expect(JSON.parse(restored.body).url).toBe(`${origin}${resource}`)
  expect(JSON.parse((await f.call(`${resource}/data`)).body)).toEqual(blueHouse)
})

it("pages large scenes, patches original indices and returns complete reads beyond 68 KiB", async () => {
  const f = await setup()
  const owner = { chatId: 123, userId: 123, topicId: null }
  let sourceMessageId = 0
  const turn = async (tool: string, args: unknown) => {
    f.tool(tool, args)
    await f.registry.submit(123, "Edit this scene", {
      sceneActor: { userId: owner.userId, topicId: null, hasReply: false },
      delivery: {
        sourceMessageId: ++sourceMessageId,
        statusMessageId: 500 + sourceMessageId,
        mode: "default",
      },
    })
    return f.lastOutput()
  }
  const details = (output: string) => JSON.parse(output.split("\n")[0] ?? "")
  const { id } = details(await turn("create_three_scene", { scene: house }))
  const objects = Array.from({ length: 1000 }, (_, i) => ({
    ...house.objects[0],
    position: [i, 1, 0],
  }))
  f.scenes.update(owner, id, 1, { ...house, objects }, "large")
  const first = details(await turn("read_three_scene", {}))
  expect(first).toMatchObject({ id, revision: 2, objectCount: 1000, offset: 0, nextOffset: 64 })
  expect(first.scene.objects).toEqual(objects.slice(0, 64))
  const page = details(await turn("read_three_scene", { offset: first.nextOffset, limit: 2 }))
  expect(page).toMatchObject({
    offset: 64,
    nextOffset: 66,
    scene: { objects: objects.slice(64, 66) },
  })
  const patch = {
    background: "#aabbcc",
    editObjects: [{ index: 65, set: { color: "#112233" } }],
    removeObjects: [0],
    addObjects: [house.objects[1]],
  }
  for (const args of [{ expectedRevision: 2 }, { expectedRevision: 2, scene: house, patch }]) {
    expect(await turn("update_three_scene", args)).toContain("Invalid scene tool arguments")
  }
  const updated = details(await turn("update_three_scene", { expectedRevision: 2, patch }))
  expect(updated).toMatchObject({ id, revision: 3, objectCount: 1000 })
  expect(updated).not.toHaveProperty("scene")
  expect(await turn("update_three_scene", { expectedRevision: 2, patch })).toContain(
    "scene changed",
  )
  const metadata = details(await turn("read_three_scene", { limit: 0 }))
  expect(metadata).toMatchObject({
    revision: 3,
    objectCount: 1000,
    scene: { objects: [], background: "#aabbcc" },
  })
  const full = await turn("read_three_scene", { limit: 2048 })
  expect(Buffer.byteLength(full)).toBeGreaterThan(68 * 1024)
  expect(full).toContain("Anyone with the permanent URL")
  const latest = details(full)
  expect(latest).not.toHaveProperty("nextOffset")
  expect(latest.scene).toEqual(f.scenes.readPublic(id))
  expect(latest.scene.objects[64]).toEqual({ ...objects[65], color: "#112233" })
  expect(latest.scene.objects.at(-1)).toEqual(house.objects[1])
})

it("binds only authorized forks or a single private scene; fails closed without an admitted actor", async () => {
  const f = await setup()
  let sequence = 0
  const turn = async (
    chatId: number,
    tool: string,
    args: unknown,
    options: SubmissionOptions,
    expected: string,
  ) => {
    const messageId = ++sequence
    f.tool(tool, args)
    const result = await f.registry.submit(chatId, "Offline scene request", {
      delivery: { sourceMessageId: messageId, statusMessageId: 500 + messageId, mode: "default" },
      ...options,
    })
    expect(f.lastOutput()).toContain(expected)
    if ("checkpoint" in result)
      await f.registry.recordDelivery(chatId, result.checkpoint, [500 + messageId])
    return 500 + messageId
  }
  const actor = { userId: 7, topicId: 20, hasReply: false }
  await turn(
    -100,
    "create_three_scene",
    { scene: house },
    { routing: "main" },
    "attributable Telegram request",
  )
  const group = await turn(
    -100,
    "create_three_scene",
    { scene: house },
    { routing: "main", sceneActor: actor },
    "Anyone with the permanent URL",
  )
  const [groupScene] = f.scenes.list({}).items
  if (!groupScene) throw new Error("Group scene missing")
  const reply = { routing: "reply" as const, replyToMessageId: group }
  for (const denied of [
    { ...actor, userId: 8 },
    { ...actor, topicId: 21 },
  ]) {
    await turn(
      -100,
      "update_three_scene",
      { scene: blueHouse, expectedRevision: 1 },
      { ...reply, sceneActor: denied },
      "Reply to the intended",
    )
  }
  await turn(
    -100,
    "read_three_scene",
    {},
    { ...reply, replyToMessageId: 99_999, sceneActor: actor },
    "Reply to the intended",
  )
  const branch = { ...reply, sceneActor: { ...actor, hasReply: true } }
  const alternate = await turn(
    -100,
    "create_three_scene",
    { scene: blueHouse },
    branch,
    "Anyone with the permanent URL",
  )
  await turn(
    -100,
    "read_three_scene",
    {},
    { ...branch, replyToMessageId: alternate },
    "blue gable roof",
  )
  await turn(-100, "read_three_scene", {}, branch, "red gable roof")

  f.pi.enqueue("read_three_scene", {}, false)
  const ambiguous = await turn(
    -100,
    "create_three_scene",
    { scene: blueHouse },
    branch,
    "Anyone with the permanent URL",
  )
  await turn(
    -100,
    "read_three_scene",
    {},
    { ...branch, replyToMessageId: ambiguous },
    "Reply to the intended",
  )
  const privateActor = { userId: 123, topicId: null, hasReply: false }
  const privateOptions = { sceneActor: privateActor }
  await turn(
    123,
    "create_three_scene",
    { scene: house },
    privateOptions,
    "Anyone with the permanent URL",
  )
  await turn(123, "read_three_scene", {}, privateOptions, "red gable roof")
  await turn(
    123,
    "create_three_scene",
    { scene: { ...house, title: "Another house" } },
    privateOptions,
    "Anyone with the permanent URL",
  )
  await turn(123, "read_three_scene", {}, privateOptions, "Reply to the intended")
  await turn(
    123,
    "unpublish_three_scene",
    { url: `${origin}/three/${groupScene.id}` },
    privateOptions,
    "Reply to the intended",
  )
  const scope = { userId: 7, chatId: -100, topicId: 20 }
  expect(f.scenes.readOwned(scope, groupScene.id)?.revision).toBe(1)
  expect(f.scenes.readOwned(scope, groupScene.id)?.status).toBe("published")
  await f.registry.reset(-100)
  await turn(
    -100,
    "unpublish_three_scene",
    { url: `${origin}/three/${groupScene.id}` },
    { routing: "main", sceneActor: actor },
    "This scene is not public",
  )
  expect(f.scenes.readOwned(scope, groupScene.id)?.status).toBe("unpublished")
})

it("keeps the scene on an interrupted progress reply without resuming work under a new policy", async () => {
  const f = await setup()
  const submit = (id: number, reply?: number, userId = 7, topicId = 20) =>
    f.registry.submit(-100, `Scene request ${id}`, {
      routing: reply ? "reply" : "main",
      replyToMessageId: reply,
      sceneActor: { userId, topicId, hasReply: reply !== undefined },
      delivery: { sourceMessageId: id, statusMessageId: 500 + id, mode: "default" },
    })
  f.tool("create_three_scene", { scene: house })
  const original = await submit(1)
  if (original.kind !== "completed") throw new Error("Scene missing")
  await f.registry.recordDelivery(-100, original.checkpoint, [501])
  const [saved] = f.scenes.list({}).items
  if (!saved) throw new Error("Scene was not saved")

  const release = f.pi.pauseNextRequest()
  const before = f.pi.requests.length
  const interrupted = submit(2, 501).catch(() => undefined)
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
  await f.restart()
  const deliver = vi.fn(async () => true)
  await f.registry.recover([-100], deliver)
  expect(f.pi.requests).toHaveLength(before + 1)
  expect(deliver).not.toHaveBeenCalled()

  for (const [id, user, topic] of [
    [3, 8, 20],
    [4, 7, 21],
  ] as const) {
    f.tool("read_three_scene", {})
    await submit(id, 502, user, topic)
    expect(f.lastOutput()).toContain("Reply to the intended")
  }
  f.pi.enqueueAnswer("Ready to continue.")
  const tail = await submit(5, 502)
  if (tail.kind !== "completed") throw new Error("Follow-up missing")
  await f.registry.recordDelivery(-100, tail.checkpoint, [505])
  await f.restart()
  f.tool("update_three_scene", { expectedRevision: 1, scene: blueHouse })
  await submit(6, 505)
  expect(f.lastOutput()).toContain(saved.id)
  expect(f.scenes.readOwned({ userId: 7, chatId: -100, topicId: 20 }, saved.id)?.spec).toEqual(
    blueHouse,
  )
  expect(deliver).not.toHaveBeenCalled()
  await f.registry.reset(-100)
  f.tool("read_three_scene", {})
  await submit(7, 502)
  expect(f.lastOutput()).toContain("Reply to the intended")
})

it("keeps one publication through a repeated create and recovery of an unacknowledged answer", async () => {
  const f = await setup()
  const actor = { userId: 7, topicId: 20, hasReply: false }
  f.pi.enqueue("create_three_scene", { scene: house }, false)
  f.tool("create_three_scene", { scene: blueHouse })
  const first = await f.registry.submit(-100, "Draw a 3D house", {
    delivery: { mode: "default", sourceMessageId: 1, statusMessageId: 501 },
    routing: "main",
    sceneActor: actor,
  })
  const [saved] = f.scenes.list({}).items
  if (!saved) throw new Error("Scene was not committed")
  const scope = { userId: 7, chatId: -100, topicId: 20 }
  expect(f.scenes.list({}).items).toHaveLength(1)
  expect(f.scenes.readOwned(scope, saved.id)?.spec).toEqual(house)
  expect(first).toMatchObject({ kind: "completed", text: expect.stringContaining(saved.id) })

  // No Telegram acknowledgement was committed. Reopening must deliver the saved answer, not run create again.
  const requestsBefore = f.pi.requests.length
  await f.restart()
  const delivered = vi.fn(async () => true)
  await f.registry.recover([-100], delivered)
  await vi.waitFor(() => expect(delivered).toHaveBeenCalledOnce())
  expect(delivered).toHaveBeenCalledWith(
    -100,
    expect.objectContaining({ text: expect.stringContaining(saved.id) }),
    expect.objectContaining({ statusMessageId: 501 }),
    expect.objectContaining({ entryId: expect.any(String) }),
    expect.any(Function),
  )
  expect(f.pi.requests).toHaveLength(requestsBefore)
  expect(f.scenes.list({}).items).toHaveLength(1)

  f.tool("update_three_scene", { expectedRevision: 1, scene: blueHouse })
  await f.registry.submit(-100, "Make the roof blue", {
    routing: "reply",
    replyToMessageId: 501,
    sceneActor: { ...actor, hasReply: true },
    delivery: { mode: "default", sourceMessageId: 2, statusMessageId: 502 },
  })
  expect(f.scenes.readOwned(scope, saved.id)).toMatchObject({ revision: 2, spec: blueHouse })
})
