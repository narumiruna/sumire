import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { appendFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { setTimeout as delay } from "node:timers/promises"
import { defineTool } from "@earendil-works/pi-durable"
import { McpAdmin } from "../../src/admin/mcp.js"
import { AdminStore } from "../../src/admin/store.js"
import { createBotModelRuntime } from "../../src/agent/model-runtime.js"
import { createPiSessionFactory } from "../../src/agent/pi-session-factory.js"
import {
  ChatSessionRegistry,
  type SessionHandle,
  type SubmissionOptions,
} from "../../src/agent/session-registry.js"
import { loadSettings } from "../../src/config/settings.js"
import { createMorselPublisher } from "../../src/morsel.js"
import { ScheduleStore } from "../../src/schedules/store.js"
import { createTelegramAgentBot } from "../../src/telegram/bot.js"
import { createTelegramDelivery } from "../../src/telegram/delivery.js"
import { runScheduledTask } from "../../src/telegram/scheduled-task.js"

const phase = process.argv[2]
assert.ok(phase && ["seed", "baseline", "migrate", "resume", "rollback"].includes(phase))
const remote = phase === "migrate" || phase === "resume"
const root = `/experiment/${remote ? "current" : phase}`
if (phase === "seed") {
  mkdirSync(`${root}/instructions`, { recursive: true })
  writeFileSync(`${root}/instructions/APPEND_SYSTEM.md`, "Offline rehearsal. {{SOUL_SECTION}}")
  writeFileSync("/experiment/calls", "")
} else if (phase !== "resume") {
  cpSync("/experiment/snapshot", root, { recursive: true, force: false, errorOnExist: true })
}
const settings = loadSettings({ BOT_ADMIN_ID: "7", BOT_TOKEN: "offline" }, root)
const logger = { info() {}, debug() {}, warn: console.warn, error: console.error }
// Observe denied work without changing the policy decision.
class RehearsalStore extends AdminStore {
  denied = 0
  override assertChat(id: number, revision?: number) {
    try {
      super.assertChat(id, revision)
    } catch (error) {
      this.denied++
      throw error
    }
  }
}
const store = new RehearsalStore(`${root}/admin.sqlite`, settings.botAdminId)
const mcp = new McpAdmin(store, root)
const { modelRuntime } = await createBotModelRuntime(`${root}/provider`)
const image =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
const model = "offline-vision"
const hold = Symbol("partial response")
const replies: (string | typeof hold | { name: string; args: unknown })[] = []
const prompts: string[] = []
// This log is deliberately outside the snapshot. M = provider request, T = unsafe tool.
const calls = () => readFileSync("/experiment/calls", "utf8")
const before = calls()

// Real Pi Chat Completions adapter, local signed-in provider, no model service or secrets.
const provider = createServer(async (request, response) => {
  appendFileSync("/experiment/calls", "M")
  assert.equal(request.url, "/v1/chat/completions")
  assert.equal(request.headers.authorization, "Bearer synthetic-only")
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString())
  assert.equal(body.model, model)
  // Inspect the current tool result separately: its value may also occur in older code.
  if (replies[0] === "branch-continuation") {
    const last = body.messages.at(-1)
    assert.equal(last.role, "tool")
    assert.match(JSON.stringify(last.content), /counted-effect/)
    assert.match(JSON.stringify(last.content), /persisted-value/)
  }
  prompts.push(JSON.stringify(body.messages))
  const reply = replies.shift()
  assert.ok(reply, "Unexpected provider call")
  const id = `response-${calls().length}`
  const emit = (delta: unknown, finish_reason: string | null = null) => {
    const data = {
      id,
      object: "chat.completion.chunk",
      created: 1,
      model,
      choices: [{ index: 0, delta, finish_reason }],
    }
    response.write(`data: ${JSON.stringify(data)}\n\n`)
  }
  response.writeHead(200, { "content-type": "text/event-stream" })
  emit({ role: "assistant" })
  if (reply === hold) {
    emit({ content: "partial-only" })
    return
  }
  if (typeof reply === "string") {
    emit({ content: reply })
    emit({}, "stop")
  } else {
    emit({
      tool_calls: [
        {
          index: 0,
          id: `call-${id}`,
          type: "function",
          function: { name: reply.name, arguments: JSON.stringify(reply.args) },
        },
      ],
    })
    emit({}, "tool_calls")
  }
  response.end("data: [DONE]\n\n")
})
await new Promise<void>((ready) => provider.listen(0, "127.0.0.1", ready))
const address = provider.address()
assert.ok(address && typeof address !== "string")
modelRuntime.registerProvider("openai", {
  baseUrl: `http://127.0.0.1:${address.port}/v1`,
  api: "openai-completions",
  apiKey: "synthetic-only",
  models: [
    {
      id: model,
      name: model,
      input: ["text", "image"],
      reasoning: false,
      contextWindow: 100_000,
      maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: { supportsDeveloperRole: false, supportsReasoningEffort: false },
    },
  ],
})
const effect = defineTool({
  name: "write",
  description: "Count an irreversible synthetic write.",
  parameters: { type: "object", properties: {} },
  replay: "unsafe",
  async execute() {
    appendFileSync("/experiment/calls", "T")
    return { output: [{ type: "text", text: "counted-effect" }] }
  },
})
const bridge = remote
  ? new (await import("../../src/agent/bridge/host.js")).AgentHost(
      readFileSync("/token", "utf8"),
      logger,
    )
  : undefined
const execution = async () => ({ cwd: root, tools: [effect], async close() {} })
const factory = bridge
  ? await createPiSessionFactory(
      settings,
      logger,
      { store, mcp, bridge },
      undefined,
      modelRuntime,
      execution,
    )
  : await createPiSessionFactory(
      settings,
      logger,
      { store, mcp },
      undefined,
      modelRuntime,
      execution,
    )
const group = -100
const user = 123
function policy(allowUser: boolean) {
  const { policy, revision } = store.snapshot()
  policy.privateUsers = allowUser ? [user] : []
  policy.groups = [group]
  policy.tools = ["write", "update_progress", "codemode"]
  policy.model = `openai/${model}`
  policy.models = [policy.model]
  policy.thinking = "off"
  store.applied(store.save(policy, revision, "7").revision, true)
}
if (phase === "seed") policy(true)
const chatIds = await factory.listChats()
if (phase !== "seed")
  assert.deepEqual(
    chatIds.sort((a, b) => a - b),
    [group, user],
  )
const start = performance.now()
if (bridge) {
  await bridge.start()
  for (const [url, method] of [
    ["http://agent:8787/ready", "GET"],
    ["http://127.0.0.1:8788/rpc", "POST"],
  ] as const) {
    const denied = await fetch(url, {
      method,
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(2000),
    })
    assert.equal(denied.status, 401)
  }
  await bridge.migrate(settings.botSessionLogDir, chatIds)
}
const sessions = new Map<number, SessionHandle>()
const registry = new ChatSessionRegistry(
  async (id) => {
    const session = await factory.create(id)
    sessions.set(id, session)
    return session
  },
  settings.botSessionLogDir,
  logger,
  {
    control: store,
    replyTreeEnabled: true,
    resetStorage: bridge ? (id) => bridge.reset(id) : undefined,
  },
)

async function submit(
  chatId: number,
  sourceMessageId: number,
  text: string,
  options: SubmissionOptions = {},
  pending = false,
) {
  replies.push(text)
  const result = await registry.submit(chatId, `Synthetic message ${sourceMessageId}`, {
    delivery: { sourceMessageId, mode: "default" },
    ...options,
  })
  assert.equal(result.kind, "completed")
  assert.equal(result.text, text)
  assert.ok(result.checkpoint?.requestId)
  if (pending)
    writeFileSync(
      `${root}/pending`,
      JSON.stringify({ chatId, text, sourceMessageId, checkpoint: result.checkpoint }),
    )
  else await registry.recordDelivery(chatId, result.checkpoint, [sourceMessageId + 1])
}

async function recover(label: string, started: number, priorCalls: string) {
  const expected = JSON.parse(readFileSync(`${root}/pending`, "utf8"))
  const recovered: unknown[] = []
  // Inspect the same SessionHandles used by the registry, including the durable ack.
  for (const id of chatIds) {
    await registry.isPendingStatus(id, 1)
    const session = sessions.get(id)
    assert.ok(session)
    await session.recoverPending(async (answer, delivery) => {
      const { requestId, entryId, text } = answer
      assert.ok(requestId)
      recovered.push({
        chatId: id,
        text,
        sourceMessageId: delivery.sourceMessageId,
        checkpoint: { sessionId: session.sessionId, entryId, generation: 0, requestId },
      })
      await session.acknowledge(requestId, delivery.sourceMessageId + 1)
    })
    assert.equal(await session.hasPendingResponses(), false)
  }
  assert.deepEqual(recovered, [expected])
  assert.equal(
    calls(),
    priorCalls,
    "Recovery must not repeat a provider request or external effect",
  )
  console.log({ phase: label, recoveryMs: Math.round(performance.now() - started) })
}

async function workload() {
  const started = performance.now()
  const steps = [{ text: "Offline progress", status: "completed" }]
  const updates: unknown[] = []
  replies.push(
    { name: "update_progress", args: { steps } },
    { name: "codemode", args: { code: "return [load('key'), await tools.write({})]" } },
  )
  await submit(
    group,
    40,
    "branch-continuation",
    {
      routing: "reply",
      replyToMessageId: 21,
      onProgress: (snapshot) => updates.push(snapshot),
      images: [{ type: "image", data: image, mimeType: "image/png" }],
    },
    true,
  )
  assert.deepEqual(updates, [steps])
  const first = prompts[0] ?? ""
  assert.ok(first.includes(image))
  assert.match(first, /seed-answer/)
  assert.match(first, /branch-only/)
  assert.doesNotMatch(first, /main-only|private-only|branch-continuation/)
  assert.equal(calls(), `${before}MMTM`)
  console.log({
    phase,
    workloadMs: Math.round(performance.now() - started),
    nodeRssBytes: process.memoryUsage.rss(),
    stateKiB: Number(execFileSync("du", ["-sk", root], { encoding: "utf8" }).split("\t")[0]),
    models: prompts.length,
    effects: 1,
  })
}

const schedules = new ScheduleStore(store)
async function until(check: () => boolean, failure: string) {
  const deadline = performance.now() + 30_000
  while (!check()) {
    assert.ok(performance.now() < deadline, failure)
    await delay(50)
  }
}

async function interrupt(revoke: boolean) {
  const prior = calls()
  if (!revoke) replies.push({ name: "write", args: {} })
  replies.push(hold)
  const turn = registry
    .submit(user, "Interrupt the provider", {
      delivery: { sourceMessageId: revoke ? 90 : 50, mode: "default" },
    })
    .then(
      () => false,
      () => true,
    )
  await until(() => !replies.length, "Provider did not start a partial response")
  const expected = prior + (revoke ? "M" : "MTM")
  assert.equal(calls(), expected)
  if (revoke) policy(false)
  else replies.push("alarm-answer")
  console.log("RESTART_AGENT")
  await once(process.stdin, "data")
  const started = performance.now()
  assert.ok(await turn, "Observer should disconnect when workerd dies")
  // No request to the worker can wake this object. Wait for its Alarm alone.
  if (revoke) {
    const denied = store.denied
    await until(() => store.denied > denied, "Alarm did not check revoked authorization")
    assert.equal(calls(), expected)
    await assert.rejects(registry.submit(user, "Revoked chat"), { status: 403 })
    console.log("Stale Alarm denied without calling the provider")
    return
  }
  await until(() => !replies.length, "Alarm did not resume the interrupted turn")
  const session = sessions.get(user)
  assert.ok(session)
  const delivered: string[] = []
  await session.recoverPending(async (answer, delivery) => {
    assert.equal(delivery.sourceMessageId, 50)
    assert.ok(answer.requestId)
    delivered.push(answer.text)
    await session.acknowledge(answer.requestId, 51)
  })
  assert.deepEqual(delivered, ["alarm-answer"])
  assert.equal(calls(), `${expected}M`, "Interrupted turn repeated the committed tool")
  console.log({ phase: "worker Alarm", recoveryMs: Math.round(performance.now() - started) })
}

async function routing() {
  const original = sessions.get(group)?.sessionId
  assert.ok(original)
  // The encoded input exceeds one session event frame. Only the provider needs it.
  const data = Buffer.alloc(settings.botImageMaxBytes).toString("base64")
  await submit(group, 80, "article-answer", {
    routing: "article",
    images: [{ type: "image", data, mimeType: "image/png" }],
  })
  assert.ok(prompts.at(-1)?.includes(data), "The provider did not receive the full image")
  assert.doesNotMatch(prompts.at(-1) ?? "", /seed-answer|main-only|branch-only/)
  const inspected = await registry.inspectDurable(
    group,
    { view: "conversations", limit: 20 },
    AbortSignal.timeout(5000),
  )
  assert.equal(inspected.state, "loaded")
  assert.ok(inspected.items.length >= 4)
  replies.push(hold)
  const cancelled = registry
    .submit(group, "Cancel this", {
      routing: "main",
      delivery: { sourceMessageId: 82, mode: "default" },
    })
    .then(
      (result) => result.kind !== "completed",
      () => true,
    )
  await until(() => !replies.length, "Cancel fixture did not start")
  assert.ok(await registry.cancel(group))
  assert.ok(await cancelled)
  assert.equal(await sessions.get(group)?.hasPendingResponses(), false)
  await registry.reset(group)
  await submit(group, 84, "after-reset", { routing: "main" })
  assert.notEqual(sessions.get(group)?.sessionId, original)
  assert.doesNotMatch(prompts.at(-1) ?? "", /seed-answer|main-only|branch-only|article-answer/)
  assert.match(prompts.find((value) => value.includes("synthetic-update")) ?? "", /private-only/)
  console.log("Independent article, WebUI inspection, cancellation and reset passed")
}

async function telegram() {
  const prior = calls()
  // Feed grammY synthetic updates and replace only the Telegram transport.
  const { bot } = createTelegramAgentBot(settings, registry, logger, { control: store })
  const chat = { id: user, type: "private" as const, first_name: "Offline" }
  const edits: string[] = []
  let nextId = 80
  bot.api.config.use(async (_previous, method, payload) => {
    if (method === "getMe")
      return {
        ok: true,
        result: { id: 9, is_bot: true, first_name: "Offline", username: "offline_bot" },
      } as never
    if (method === "editMessageReplyMarkup") return { ok: true, result: true } as never
    assert.ok(["sendMessage", "sendRichMessage", "editMessageText"].includes(method))
    if (method === "editMessageText") {
      edits.push(JSON.stringify(payload))
      return { ok: true, result: true } as never
    }
    return {
      ok: true,
      result: { message_id: nextId++, date: 1, chat, text: "Synthetic status" },
    } as never
  })
  await bot.init()
  const run = schedules.claim(Date.now() + 60_000)
  assert.ok(run)
  replies.push("scheduled-delivery")
  const delivery = createTelegramDelivery(createMorselPublisher(settings), logger)
  await runScheduledTask(run.schedule, bot, registry, delivery, () => store.allows(user), logger)
  schedules.finish(run, true)
  assert.match(prompts.at(-1) ?? "", /persisted-schedule/)
  assert.match(edits[0] ?? "", /scheduled-delivery/)
  replies.push("update-delivery")
  await bot.handleUpdate({
    update_id: 70,
    message: {
      chat,
      message_id: 70,
      date: 1,
      text: "synthetic-update",
      from: { id: user, is_bot: false, first_name: "Offline" },
    },
  })
  assert.match(prompts.at(-1) ?? "", /synthetic-update/)
  assert.match(edits.at(-1) ?? "", /update-delivery/)
  assert.equal(await sessions.get(user)?.hasPendingResponses(), false)

  assert.equal(calls(), `${prior}MM`)
}

try {
  if (phase === "seed") {
    store.observe(user, "private", "Offline")
    schedules.create(
      {
        chatId: user,
        task: "persisted-schedule",
        runAt: Date.now() + 1000,
        timeZone: "UTC",
        repeatMinutes: null,
      },
      "7",
    )
    replies.push({ name: "codemode", args: { code: "store('key', 'persisted-value')" } })
    await submit(group, 10, "seed-answer", { routing: "main" })
    await submit(group, 20, "branch-only", { routing: "reply", replyToMessageId: 11 })
    await submit(user, 10, "private-only")
    await submit(group, 30, "main-only", { routing: "main" }, true)
    assert.equal(calls(), "MMMMM")
  } else {
    if (phase === "resume") assert.equal(before, readFileSync(`${root}/crash`, "utf8"))
    await recover(phase, start, before)
    if (phase === "resume") {
      await interrupt(false)
      assert.match(prompts[0] ?? "", /private-only/)
      await telegram()
      await routing()
      await interrupt(true)
      await registry.invalidatePolicies()
      policy(true)
      const prior = calls()
      await registry.isPendingStatus(user, 90)
      assert.equal(await sessions.get(user)?.hasPendingResponses(), false)
      assert.equal(calls(), prior, "Reapproving the chat must not revive revoked work")
    } else {
      assert.equal(schedules.list().items[0]?.state, "active")
      await workload()
      if (phase === "migrate") {
        writeFileSync(`${root}/crash`, calls())
        process.kill(process.pid, "SIGKILL")
      }
    }
  }
} finally {
  await registry.dispose()
  await bridge?.close()
  await mcp.close()
  store.close()
  provider.close()
  provider.closeAllConnections()
}
