import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

// Exercise the production build without Vitest, provider credentials, or Telegram polling.
const appRoot = process.env.SUMIRE_APP_ROOT ?? fileURLToPath(new URL("../..", import.meta.url))
const projectRoot = path.resolve(appRoot, "../..")
if (process.env.SUMIRE_SMOKE_PRODUCTION === "true") {
  assert.equal(process.platform, "linux")
  assert.equal(process.arch, "x64")
  assert.notEqual(process.getuid(), 0)
  assert.equal(existsSync(path.join(projectRoot, "node_modules/vitest")), false)
}
const { createPiSessionFactory } = await import(
  pathToFileURL(path.join(appRoot, "dist/agent/pi-session-factory.js"))
)
const { AdminStore } = await import(pathToFileURL(path.join(appRoot, "dist/admin/store.js")))
const { McpAdmin } = await import(pathToFileURL(path.join(appRoot, "dist/admin/mcp.js")))
const { loadSettings } = await import(pathToFileURL(path.join(appRoot, "dist/config/settings.js")))
const { createBotModelRuntime } = await import(
  pathToFileURL(path.join(appRoot, "dist/agent/model-runtime.js"))
)
const root = await mkdtemp(path.join(tmpdir(), "sumire-codemode-smoke-"))
const replies = []
let callId = 0
const errors = []
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.url, "/v1/chat/completions")
    let body = ""
    for await (const chunk of request) body += chunk
    const payload = JSON.parse(body)
    assert.equal(payload.tools.find((tool) => tool.function?.name === "codemode")?.type, "function")
    const reply = replies.shift()
    assert.ok(reply, "Unexpected fixture request")
    const id = `smoke-${++callId}`
    const emit = (delta, finishReason = null) =>
      response.write(
        `data: ${JSON.stringify({
          id,
          object: "chat.completion.chunk",
          created: 1,
          model: payload.model,
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        })}\n\n`,
      )
    response.writeHead(200, { "content-type": "text/event-stream" })
    emit({ role: "assistant" })
    if (reply.tool) {
      emit({
        tool_calls: [
          {
            index: 0,
            id: `call-${callId}`,
            type: "function",
            function: { name: reply.tool, arguments: JSON.stringify(reply.args) },
          },
        ],
      })
      emit({}, "tool_calls")
    } else {
      emit({ content: "Offline smoke completed." })
      emit({}, "stop")
    }
    response.end("data: [DONE]\n\n")
  } catch (error) {
    errors.push(error)
    response.writeHead(500)
    response.end("Invalid smoke fixture request")
  }
})
let session
let control
try {
  await cp(path.join(projectRoot, "instructions"), path.join(root, "instructions"), {
    recursive: true,
  })
  await writeFile(path.join(root, "mcp.json"), JSON.stringify({ mcpServers: {} }))
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const settings = {
    ...{
      ...loadSettings({ BOT_ADMIN_ID: "7", BOT_VM_BACKEND: "native" }, root),
      botCodemodeTimeoutSeconds: 1,
    },
    botAgentMaxAttempts: 1,
  }
  const logger = { debug() {}, info() {}, warn() {}, error() {} }
  const { modelRuntime } = await createBotModelRuntime(
    path.join(settings.botSessionLogDir, ".pi-agent"),
  )
  modelRuntime.registerProvider("openai", {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    api: "openai-completions",
    apiKey: "offline-smoke-key",
    models: [
      {
        id: "gpt-6.1-sol",
        name: "Offline smoke",
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        reasoning: false,
        input: ["text", "image"],
        contextWindow: 100_000,
        maxTokens: 20_000,
        compat: { supportsDeveloperRole: false, supportsReasoningEffort: false },
      },
    ],
  })
  control = { store: new AdminStore(path.join(root, "admin.sqlite"), 123) }
  control.mcp = new McpAdmin(control.store, root)
  const factory = await createPiSessionFactory(settings, logger, control, undefined, modelRuntime)
  const state = control.store.snapshot()
  state.policy.privateUsers = [123]
  state.policy.tools = factory.toolNames
  state.policy.models = ["openai/gpt-6.1-sol"]
  state.policy.model = state.policy.models[0]
  control.store.save(state.policy, state.revision, "123")
  control.store.applied(state.revision + 1, true)
  session = await factory.create(123)
  const call = async (tool, args) => {
    replies.push({ tool, args }, { text: true })
    await session.prompt("Execute the queued offline smoke fixture.")
    const result = session.messages
      .filter((message) => message.role === "toolResult" && message.toolName === tool)
      .at(-1)
    assert.ok(result)
    assert.equal(replies.length, 0)
    return result
  }
  assert.equal(session.cwd, "/workspace")
  assert.ok(!session.systemPrompt.includes(root))
  const progress = await call("update_progress", { steps: [{ text: "smoke", status: "pending" }] })
  assert.equal(progress.isError, false)
  const result = await call("codemode", {
    code: `
await tools.write({ path: 'smoke.txt', content: 'native-worker-ok' });
const results = await Promise.all([tools.read({ path: 'smoke.txt' }), tools.bash({ command: 'if command -v node; then exit 1; fi; test "$HOME" = /workspace && test "$PWD" = /workspace && printf -- -shell >> /workspace/smoke.txt && printf native-bash-ok', timeout: 5 })]);
text(results); store('marker', 'persisted');`,
  })
  assert.equal(result.isError, false)
  assert.ok(JSON.stringify(result.content).includes("native-worker-ok"))
  assert.ok(JSON.stringify(result.content).includes("native-bash-ok"))
  assert.equal(
    (
      await call("edit", {
        path: "smoke.txt",
        edits: [{ oldText: "native-worker-ok-shell", newText: "edited-by-pi" }],
      })
    ).isError,
    false,
  )
  await session.dispose()
  session = await factory.create(123)
  assert.deepEqual((await call("read", { path: "/workspace/smoke.txt" })).content, [
    { type: "text", text: "edited-by-pi" },
  ])
  const outside = path.join(root, "outside.txt")
  await writeFile(outside, "outside-only")
  assert.equal((await call("read", { path: outside })).isError, true)
  assert.equal(
    (
      await call("codemode", {
        code: `await tools.write({path:${JSON.stringify(outside)},content:"changed"})`,
      })
    ).isError,
    true,
  )
  const rejected = await call("bash", { command: `cat '${outside}'` })
  assert.equal(rejected.isError, true)
  assert.ok(!JSON.stringify(rejected.content).includes("outside-only"))
  assert.equal(await readFile(outside, "utf8"), "outside-only")
  assert.deepEqual((await call("codemode", { code: "return load('marker')" })).content.at(-1), {
    type: "text",
    text: "persisted",
  })
  const timeout = await call("codemode", {
    code: '// @options: {"timeout_ms": 60000}\nwhile (true) {}',
  })
  assert.equal(timeout.isError, true)
  assert.ok(JSON.stringify(timeout.content).includes("1000ms host deadline"))
  assert.equal((await call("codemode", { code: "return 'recovered'" })).isError, false)
  assert.deepEqual(errors, [])
  console.log(
    "PASS: production Pi worker/WASM, native tools, direct progress, persistence, host deadline and recovery; no external model or Telegram requests.",
  )
} finally {
  if (session) {
    await session.abort()
    await session.dispose()
  }
  await new Promise((resolve) => server.close(resolve))
  await control?.mcp.close()
  control?.store.close()
  await rm(root, { recursive: true, force: true })
}
