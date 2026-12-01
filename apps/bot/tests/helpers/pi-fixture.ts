import assert from "node:assert/strict"
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { ModelRuntime } from "@earendil-works/pi-coding-agent"
import type { DurableSession } from "../../src/agent/durable/session.js"
import { loadSettings, type Settings } from "../../src/config/settings.js"
import type { Logger } from "../../src/logging.js"
import { createTestSessionFactory as createPiSessionFactory } from "./session-factory.js"

interface CompletionRequest {
  model: string
  tools: Array<{ type: string; function: { name: string; parameters: Record<string, unknown> } }>
  messages: Array<{ role: string; content: unknown }>
}

type AnswerText = string | ((request: CompletionRequest) => string)
type Reply =
  | { tool: string; args: unknown }
  | { text: AnswerText }
  | { error: string; status: number }

/** A local fixture speaks the real Chat Completions wire contract, without calling a model. */
export async function createPiFixture(overrides: Partial<Settings> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "sumire-codemode-test-"))
  const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..")
  await cp(path.join(repositoryRoot, "instructions"), path.join(root, "instructions"), {
    recursive: true,
  })
  await writeFile(path.join(root, "mcp.json"), JSON.stringify({ mcpServers: {} }))
  const replies: Reply[] = []
  const requests: CompletionRequest[] = []
  const requestErrors: unknown[] = []
  let callId = 0
  let nextRequestGate: Promise<void> | undefined
  let disconnectedRequests = 0
  const server = createServer(async (request, response) => {
    response.on("close", () => {
      if (!response.writableEnded) disconnectedRequests++
    })
    try {
      assert.equal(request.url, "/v1/chat/completions")
      // Decode once so HTTP chunk boundaries cannot corrupt multibyte prompts.
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as CompletionRequest
      requests.push(payload)

      const gate = nextRequestGate
      nextRequestGate = undefined
      if (gate) await gate
      if (response.destroyed) return
      const reply = replies.shift()
      assert.ok(reply, "Unexpected model request")
      if ("error" in reply) {
        response.writeHead(reply.status, { "content-type": "application/json" })
        response.end(
          JSON.stringify({ error: { message: reply.error, type: "invalid_request_error" } }),
        )
        return
      }
      const id = `fixture-${++callId}`
      const chunk = (delta: unknown, finishReason: string | null = null) => ({
        id,
        object: "chat.completion.chunk",
        created: 1,
        model: payload.model,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      })
      response.writeHead(200, { "content-type": "text/event-stream" })
      const emit = (data: unknown) => response.write(`data: ${JSON.stringify(data)}\n\n`)
      emit(chunk({ role: "assistant" }))
      if ("tool" in reply) {
        emit(
          chunk({
            tool_calls: [
              {
                index: 0,
                id: `call-${callId}`,
                type: "function",
                function: { name: reply.tool, arguments: JSON.stringify(reply.args) },
              },
            ],
          }),
        )
        emit(chunk({}, "tool_calls"))
      } else {
        emit(
          chunk({ content: typeof reply.text === "function" ? reply.text(payload) : reply.text }),
        )
        emit(chunk({}, "stop"))
      }
      response.end("data: [DONE]\n\n")
    } catch (error) {
      requestErrors.push(error)
      response.writeHead(500)
      response.end("Invalid offline fixture request")
    }
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const settings = {
    ...loadSettings({ BOT_ADMIN_ID: "7" }, root),
    botAgentMaxAttempts: 1,
    ...overrides,
  }
  const logger: Logger = { debug() {}, info() {}, warn() {}, error() {} }
  const sessions = new Set<DurableSession>()
  try {
    const modelRuntime = await ModelRuntime.create({
      authPath: path.join(root, "fixture-auth.json"),
      modelsPath: null,
      modelsStorePath: path.join(root, "fixture-models-store.json"),
      refreshOnCreate: false,
    })
    modelRuntime.registerProvider("openai", {
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      api: "openai-completions",
      apiKey: "offline-fixture-key",
      models: [
        {
          id: "gpt-6.1-sol",
          name: "Offline fixture",
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          reasoning: false,
          input: ["text", "image"],
          contextWindow: 100_000,
          maxTokens: 20_000,
          compat: { supportsDeveloperRole: false, supportsReasoningEffort: false },
        },
      ],
    })
    const factory = await createPiSessionFactory(settings, logger, undefined, modelRuntime)
    const createSession = async (chatId = 123) => {
      const session = await factory.create(chatId)
      sessions.add(session)
      return session
    }
    const enqueue = (tool: string, args: unknown, finalAnswer = true) => {
      replies.push({ tool, args })
      if (finalAnswer) replies.push({ text: "Offline fixture completed." })
    }
    const call = async (session: DurableSession, tool: string, args: unknown) => {
      enqueue(tool, args)
      await session.prompt("Execute the queued offline fixture.")
      const result = session.messages
        .filter((message) => message.role === "toolResult" && message.toolName === tool)
        .at(-1)
      assert.ok(result?.role === "toolResult")
      assert.equal(replies.length, 0)
      return result
    }
    return {
      root,
      endpoint: `http://127.0.0.1:${address.port}/v1`,
      modelRuntime,
      factory,
      settings,
      logger,
      requests,
      enqueue,
      enqueueAnswer: (text: AnswerText = "Recovered answer.") => {
        replies.push({ text })
      },
      enqueueFailure: (status = 400) => {
        replies.push({ error: "Offline provider failure", status })
      },
      get disconnectedRequests() {
        return disconnectedRequests
      },
      get pendingReplies() {
        return replies.length
      },
      pauseNextRequest() {
        let release = () => {}
        nextRequestGate = new Promise<void>((resolve) => {
          release = resolve
        })
        return release
      },
      createSession,
      createFactory: () => createPiSessionFactory(settings, logger, undefined, modelRuntime),
      call,
      script: (session: DurableSession, code: string) => call(session, "codemode", { code }),
      async cleanup() {
        for (const session of sessions) {
          await session.abort()
          await session.dispose()
        }
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        )
        await rm(root, { recursive: true, force: true })
        assert.deepEqual(requestErrors, [])
        assert.equal(replies.length, 0)
      },
    }
  } catch (error) {
    server.close()
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

export function toolResultText(result: {
  content: Array<{ type: string; text?: string }>
}): string {
  return result.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
}
