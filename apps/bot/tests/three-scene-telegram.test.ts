import { mkdir, writeFile } from "node:fs/promises"
import { request } from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { text } from "node:stream/consumers"
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import { afterEach, expect, it, vi } from "vitest"
import { McpAdmin } from "../src/admin/mcp.js"
import { ProviderAdmin } from "../src/admin/providers.js"
import { createAdminServer } from "../src/admin/server.js"
import {
  SceneBindingDoc,
  SceneConversationDoc,
  sceneStatusKey,
  sceneTopicKey,
} from "../src/agent/durable/state.js"
import { ChatSessionRegistry, type SubmissionOptions } from "../src/agent/session-registry.js"
import { type SceneOwner, SceneStore } from "../src/scenes/store.js"
import { createTelegramAgentBot } from "../src/telegram/bot.js"
import { ThreeProjectStore } from "../src/three-projects/store.js"
import { liveCanvasToolNames } from "../src/three-projects/types.js"
import { TestAdminStore } from "./helpers/admin-store.js"
import { createPiFixture } from "./helpers/pi-fixture.js"
import { createTestSessionFactory } from "./helpers/session-factory.js"
import { createTelegramBotInfo } from "./helpers/telegram-bot-info.js"
import { telegramPayloadText } from "./helpers/telegram-payload.js"
import { house } from "./helpers/three-scene.js"

const origin = "https://scenes.example.test"
const group = { chatId: -100, userId: 7, topicId: 20 }
const personal = { chatId: 123, userId: 123, topicId: null }
const unpublish = "threejs_unpublish_scene"
const retired = ["create_three_scene", "read_three_scene", "update_three_scene"]
const allGrants = [...liveCanvasToolNames, ...retired]
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function submission({ chatId, userId, topicId }: SceneOwner, reply?: number): SubmissionOptions {
  const sceneActor = { userId, topicId, hasReply: reply !== undefined }
  if (chatId > 0) return { sceneActor, replyToBotMessageId: reply }
  return { sceneActor, routing: reply === undefined ? "main" : "reply", replyToMessageId: reply }
}

async function setup({
  grants = [unpublish],
  worker = false,
  sender = false,
  sceneStore = true,
  publicOrigin = origin,
} = {}) {
  const pi = await createPiFixture()
  cleanups.push(pi.cleanup)
  const control = new TestAdminStore(
    path.join(pi.root, "admin.sqlite"),
    new Set([-100, -200, 123]),
    7,
  )
  cleanups.push(() => control.close())
  const mcp = new McpAdmin(control, pi.settings.botWorkdir)
  cleanups.push(() => mcp.close())
  const sceneFile = path.join(pi.root, "artifacts", "scenes.sqlite")
  let now = 1_700_000_000_000
  let scenes = new SceneStore(sceneFile, () => now)
  cleanups.push(() => scenes.close())
  const admin = {
    ...pi.settings.admin,
    origin: publicOrigin,
    host: "127.0.0.1",
    port: 0,
    assets: path.join(pi.root, "assets"),
  }
  const { policy, revision } = control.snapshot()
  policy.tools = grants
  policy.models = ["openai/gpt-6.1-sol"]
  policy.model = "openai/gpt-6.1-sol"
  control.save(policy, revision, "7")
  control.applied(revision + 1, true)

  const projects = worker
    ? new ThreeProjectStore({
        database: path.join(pi.root, "projects.sqlite"),
        drafts: path.join(pi.root, "drafts"),
        publicPath: path.join(pi.root, "public"),
        baseDomain: "showcase.example",
      })
    : undefined
  if (projects) cleanups.push(() => projects.close())
  const open = async () => {
    const factory = await createTestSessionFactory(
      { ...pi.settings, admin },
      pi.logger,
      undefined,
      pi.modelRuntime,
      {
        store: control,
        mcp,
        scenes: sceneStore ? scenes : undefined,
        sendCanvas: sender ? async () => 700 : undefined,
        projects: projects && { store: projects, worker: { build: vi.fn(), preview: vi.fn() } },
      },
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
    return { registry, factory }
  }
  let services = await open()
  let http: ReturnType<typeof createAdminServer> | undefined
  const stop = async () => {
    await services.registry.dispose()
    await http?.stop()
    http = undefined
  }
  cleanups.push(stop)

  // Only the public-link test needs an HTTP listener. Reopen it against the new store on restart.
  const call = async (
    resource: string,
    visibility?: { status: string; expectedVisibilityRevision: number },
  ) => {
    if (!http) {
      http = createAdminServer(admin, {
        store: control,
        mcp,
        scenes,
        providers: new ProviderAdmin(pi.modelRuntime, control),
        apply: async () => {},
        tools: () => services.factory.toolNames ?? [],
      })
      await http.start()
    }
    const port = (http.server.address() as AddressInfo).port
    const session = visibility && control.createSession("7")
    return new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port,
          path: resource,
          method: visibility ? "PUT" : "GET",
          headers: {
            host: new URL(origin).host,
            ...(session && {
              cookie: `__Host-sumire-session=${session.value}`,
              origin,
              "x-csrf-token": session.csrf,
              "content-type": "application/json",
            }),
          },
        },
        (res) => {
          void text(res).then((body) => resolve({ status: res.statusCode, body }), reject)
        },
      )
      req.on("error", reject)
      req.end(JSON.stringify(visibility))
    })
  }

  let sequence = 0
  const turn = async (chatId: number, options: SubmissionOptions, prompt: string) => {
    const sourceMessageId = ++sequence
    const statusMessageId = 500 + sourceMessageId
    const result = await services.registry.submit(chatId, prompt, {
      ...options,
      delivery: { sourceMessageId, statusMessageId, mode: "default" },
    })
    if (result.kind !== "completed") throw new Error("Missing Telegram answer")
    await services.registry.recordDelivery(chatId, result.checkpoint, [statusMessageId])
    return statusMessageId
  }
  const toolOutput = () => {
    const result = pi.requests.at(-1)?.messages.findLast((message) => message.role === "tool")
    if (!result) throw new Error("Missing tool output")
    return typeof result.content === "string" ? result.content : JSON.stringify(result.content)
  }
  return {
    pi,
    admin,
    control,
    call,
    turn,
    toolOutput,
    sceneTools() {
      return pi.requests[0]?.tools
        .map((tool) => tool.function.name)
        .filter(
          (name) => retired.includes(name) || name === unpublish || name === "threejs_open_canvas",
        )
        .sort()
    },
    async withdraw(owner: SceneOwner, { url, reply }: { url?: string; reply?: number } = {}) {
      pi.enqueue(unpublish, url === undefined ? {} : { url })
      await turn(owner.chatId, submission(owner, reply), `Withdraw ${url ?? "this drawing"}`)
      return toolOutput()
    },
    get registry() {
      return services.registry
    },
    get scenes() {
      return scenes
    },
    // Seed the references left by older answers before the registry opens this chat.
    async remember(owner: SceneOwner, bindings: [messageId: number, sceneId: string][]) {
      const session = await services.factory.create(owner.chatId)
      try {
        const conversation = await session.harness.root(context)
        await conversation.commit(async (tx) => {
          const history = await tx.doc(
            SceneConversationDoc,
            conversation.id,
            sceneTopicKey(owner.topicId),
            null,
          )
          for (const [messageId, id] of bindings) {
            history.sceneIds.push(id)
            await tx.doc(SceneBindingDoc, sceneStatusKey(owner, messageId), id)
          }
        }, context)
      } finally {
        await session.dispose()
      }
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

it.each([
  ["with live delivery", {}, ["threejs_open_canvas", unpublish]],
  ["without Telegram canvas delivery", { sender: false }, [unpublish]],
  ["without the scene store", { sceneStore: false }, []],
  ["without HTTPS", { publicOrigin: "http://scenes.example.test" }, []],
] as const)("keeps explicitly granted JSON tools out of Pi %s", async (_, overrides, expected) => {
  const f = await setup({ grants: allGrants, worker: true, sender: true, ...overrides })
  f.pi.enqueueAnswer("Checked available tools.")
  await f.turn(group.chatId, submission(group), "Which drawing tools can I use?")
  expect(f.sceneTools()).toEqual(expected)
})

it("serves an older drawing at its original link across restarts, Telegram withdrawal and admin restoration", async () => {
  // An upgraded installation still has the old permissions but no project worker.
  const f = await setup({ grants: allGrants, sender: true })
  await mkdir(f.admin.assets)
  await writeFile(
    path.join(f.admin.assets, "three.html"),
    "<!doctype html><main>Sumire 3D viewer</main>",
  )
  const { id } = f.scenes.create(group, house, "legacy-publication")
  const resource = `/three/${id}`
  const url = `${origin}${resource}`
  const expectPublished = async () => {
    expect(await f.call(resource)).toMatchObject({
      status: 200,
      body: expect.stringContaining("3D viewer"),
    })
    const data = await f.call(`${resource}/data`)
    expect(data.status).toBe(200)
    expect(JSON.parse(data.body)).toEqual(house)
  }
  await expectPublished()
  await f.restart()
  await f.registry.reset(group.chatId)
  await expectPublished()

  const { bot } = createTelegramAgentBot(
    { ...f.pi.settings, botToken: "offline-test-token" },
    f.registry,
    f.pi.logger,
    { control: f.control, botInfo: createTelegramBotInfo() },
  )
  const chat = {
    id: group.chatId,
    type: "supergroup",
    title: "Offline scenes",
    is_forum: true,
  } as const
  const delivered: string[] = []
  bot.api.config.use(async (_previous, _method, payload) => {
    const text = telegramPayloadText(payload) ?? ""
    delivered.push(text)
    return {
      ok: true,
      result: {
        message_id: 500,
        chat,
        date: 1_700_000_000,
        text,
        rich_message: { blocks: [{ type: "paragraph", text }] },
      },
    } as never
  })
  f.pi.enqueue(unpublish, { url }, false)
  f.pi.enqueueAnswer("The house is no longer public.")
  await bot.handleUpdate({
    update_id: 40,
    message: {
      message_id: 40,
      date: 1_700_000_000,
      chat,
      from: { id: group.userId, is_bot: false, first_name: "Creator" },
      is_topic_message: true,
      message_thread_id: group.topicId,
      text: `@test_bot withdraw ${url}`,
    },
  })
  expect(f.sceneTools()).toEqual([unpublish])
  expect(f.toolOutput()).toContain(url)
  expect(delivered).toContain("The house is no longer public.")
  expect((await f.call(resource)).status).toBe(404)
  expect((await f.call(`${resource}/data`)).status).toBe(404)
  await f.restart()
  expect((await f.call(resource)).status).toBe(404)
  const restored = await f.call(`/api/three-scenes/${id}/visibility`, {
    status: "published",
    expectedVisibilityRevision: 2,
  })
  expect(restored.status).toBe(200)
  expect(JSON.parse(restored.body)).toMatchObject({ url, status: "published" })
  await expectPublished()
})

it("requires an admitted creator in the original chat and topic even with the exact link", async () => {
  const f = await setup()
  const { id } = f.scenes.create(group, house, "group")
  const url = `${origin}/three/${id}`
  f.pi.enqueue(unpublish, { url })
  await f.turn(group.chatId, { routing: "main" }, `Withdraw ${url}`)
  const denied = f.toolOutput()
  expect(denied).not.toContain(id)
  for (const actor of [
    { ...group, userId: 8 },
    { ...group, chatId: -200 },
    { ...group, topicId: 21 },
    { ...group, topicId: null },
  ]) {
    expect(await f.withdraw(actor, { url })).toBe(denied)
  }
  expect(f.scenes.readPublic(id)).toEqual(house)
  expect(await f.withdraw(group, { url })).toContain(url)
  expect(f.scenes.readOwned(group, id)).toMatchObject({ status: "unpublished", spec: house })
})

it("never falls back to the sole private drawing for an unresolved reply or a noncanonical URL", async () => {
  const f = await setup()
  const { id } = f.scenes.create(personal, house, "personal")
  await f.remember(personal, [[41, id]])
  await f.withdraw(personal, { reply: 999 })
  const url = `${origin}/three/${id}`
  for (const invalid of [
    "",
    `/three/${id}`,
    `https://elsewhere.example.test/three/${id}`,
    `${origin}/ignored/../three/${id}`,
    `${url}?share=1`,
    `${url}#fragment`,
    `${url}/data`,
  ]) {
    await f.withdraw(personal, { url: invalid })
    expect(f.scenes.readPublic(id), invalid).toEqual(house)
  }
  await f.withdraw(personal)
  expect(f.scenes.readPublic(id)).toBeUndefined()
})

it("does not guess between private drawings; a bound reply or an exact URL selects only its target", async () => {
  const f = await setup()
  const first = f.scenes.create(personal, house, "first")
  const second = f.scenes.create(personal, { ...house, title: "Another house" }, "second")
  await f.remember(personal, [
    [41, first.id],
    [42, second.id],
  ])
  await f.withdraw(personal)
  expect(f.scenes.readPublic(first.id)).toEqual(house)
  expect(f.scenes.readPublic(second.id)).toEqual(second.spec)
  await f.withdraw(personal, { reply: 42 })
  expect(f.scenes.readPublic(first.id)).toEqual(house)
  expect(f.scenes.readPublic(second.id)).toBeUndefined()
  await f.withdraw(personal, { url: `${origin}/three/${first.id}` })
  expect(f.scenes.readPublic(first.id)).toBeUndefined()
})

it("keeps an interrupted reply's drawing without resuming work after a policy change and forgets it on reset", async () => {
  const f = await setup()
  const { id } = f.scenes.create(group, house, "group")
  await f.remember(group, [[41, id]])
  await f.withdraw(group)
  await f.withdraw(group, { reply: 999 })
  const release = f.pi.pauseNextRequest()
  const before = f.pi.requests.length
  const progress = 900
  const interrupted = f.registry
    .submit(group.chatId, "Discuss this drawing", {
      ...submission(group, 41),
      delivery: { mode: "default", sourceMessageId: 50, statusMessageId: progress },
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
  await f.restart()
  const deliver = vi.fn(async () => true)
  await f.registry.recover([group.chatId], deliver)
  expect(f.pi.requests).toHaveLength(before + 1)
  expect(deliver).not.toHaveBeenCalled()

  await f.withdraw({ ...group, userId: 8 }, { reply: progress })
  await f.withdraw({ ...group, topicId: 21 }, { reply: progress })
  expect(f.scenes.readPublic(id)).toEqual(house)
  f.pi.enqueueAnswer("This is the original house.")
  const followUp = await f.turn(group.chatId, submission(group, progress), "Which drawing is this?")
  await f.restart()
  await f.withdraw(group, { reply: followUp })
  expect(f.scenes.readPublic(id)).toBeUndefined()
  expect(deliver).not.toHaveBeenCalled()
  f.scenes.setVisibility(id, { status: "published", expectedVisibilityRevision: 2 })
  await f.registry.reset(group.chatId)
  await f.withdraw(group, { reply: progress })
  await f.withdraw(group, { reply: followUp })
  expect(f.scenes.readPublic(id)).toEqual(house)
})

it("recovers the unacknowledged withdrawal answer without replaying it over a later restoration", async () => {
  const f = await setup()
  const { id } = f.scenes.create(group, house, "original")
  const url = `${origin}/three/${id}`
  const delivery = { mode: "default", sourceMessageId: 1, statusMessageId: 501 } as const
  const withdraw = vi.spyOn(f.scenes, "unpublish")
  const answer = "Withdrawal confirmed."
  f.pi.enqueue(unpublish, { url }, false)
  f.pi.enqueueAnswer(answer)
  const result = await f.registry.submit(group.chatId, `Withdraw ${url}`, {
    ...submission(group),
    delivery,
  })
  expect(result).toMatchObject({ kind: "completed", text: answer })
  expect(f.scenes.readPublic(id)).toBeUndefined()
  f.scenes.setVisibility(id, { status: "published", expectedVisibilityRevision: 2 })

  // Telegram did not acknowledge the answer. Only delivery should run again.
  const requestsBefore = f.pi.requests.length
  await f.restart()
  const delivered = vi.fn(async () => true)
  await f.registry.recover([group.chatId], delivered)
  await vi.waitFor(() => expect(delivered).toHaveBeenCalledOnce())
  expect(delivered).toHaveBeenCalledWith(
    group.chatId,
    expect.objectContaining({ text: answer }),
    delivery,
    expect.objectContaining({ entryId: expect.any(String) }),
    expect.any(Function),
  )
  expect(f.pi.requests).toHaveLength(requestsBefore)

  // Even an explicit retry of the original store invocation must honor the restoration.
  const invocation = withdraw.mock.calls[0]
  if (!invocation) throw new Error("Missing withdrawal")
  expect(f.scenes.unpublish(...invocation)).toMatchObject({ id, status: "published" })
  expect(f.scenes.readPublic(id)).toEqual(house)
})
