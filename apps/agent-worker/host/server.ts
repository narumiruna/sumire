import { timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { clearTimeout, setTimeout } from "node:timers"
import { setTimeout as delay } from "node:timers/promises"
import { TextDecoder } from "node:util"
import { validateProgressArguments } from "@narumitw/sumire-progress"

const maxBytes = 64 * 1024
const toolArgs = { steps: [{ text: "Test", status: "completed" }] }

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  // Keep the socket open long enough to return 413 on an oversized chunked request.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > maxBytes) return
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) throw new Error()
  return content
    .map((part) => {
      if (part?.type !== "text" || typeof part.text !== "string") throw new Error()
      return part.text
    })
    .join("")
}

function parseCompletion(input: unknown) {
  if (!input || typeof input !== "object" || !("model" in input) || !("messages" in input)) {
    throw new Error()
  }
  const { model, messages } = input
  if (typeof model !== "string" || !model || !Array.isArray(messages)) throw new Error()
  const users: string[] = []
  for (const message of messages) {
    if (typeof message?.role !== "string") throw new Error()
    if (message.role === "user") users.push(messageText(message.content))
  }
  const last = messages.at(-1)
  if (!users.length || (last.role !== "user" && last.role !== "tool")) throw new Error()
  return {
    model,
    history: users.join(","),
    result: last.role === "tool" ? messageText(last.content) : undefined,
  }
}

export function createHostServer(token: string) {
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error("Invalid host token")
  const expected = Buffer.from(`Bearer ${token}`)
  let tools = 0
  let completions = 0
  let hold: NodeJS.Timeout | undefined
  const held = new Set<() => void>()

  function release() {
    clearTimeout(hold)
    hold = undefined
    for (const resume of held) resume()
  }

  function waitForRelease(signal: AbortSignal) {
    if (!hold || signal.aborted) return
    return new Promise<void>((resolve) => {
      const resume = () => {
        held.delete(resume)
        signal.removeEventListener("abort", resume)
        resolve()
      }
      held.add(resume)
      signal.addEventListener("abort", resume)
    })
  }

  async function stream(response: ServerResponse, input: unknown) {
    const { model, history, result } = parseCompletion(input)
    const id = ++completions
    response.writeHead(200, { "content-type": "text/event-stream" })
    const emit = (delta: unknown, finishReason: string | null = null) => {
      const chunk = {
        id: `fixture-${id}`,
        object: "chat.completion.chunk",
        created: 1,
        model,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      }
      response.write(`data: ${JSON.stringify(chunk)}\n\n`)
    }
    emit({ role: "assistant" })
    if (result === undefined) {
      emit({
        tool_calls: [
          {
            index: 0,
            id: `call-${id}`,
            type: "function",
            function: { name: "check_progress", arguments: JSON.stringify(toolArgs) },
          },
        ],
      })
      emit({}, "tool_calls")
    } else {
      emit({ content: result })
      const abort = new AbortController()
      response.once("close", () => abort.abort())
      const { signal } = abort
      await Promise.all([delay(250, undefined, { signal }), waitForRelease(signal)])
      if (signal.aborted) return
      emit({ content: ` | ${history}` })
      emit({}, "stop")
    }
    response.end("data: [DONE]\n\n")
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const reject = (status: number) => response.writeHead(status, { connection: "close" }).end()
    const auth = request.headersDistinct.authorization
    const actual = Buffer.from(auth?.[0] ?? "", "latin1")
    if (
      auth?.length !== 1 ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      return reject(401)
    }
    if (Number(request.headers["content-length"]) > maxBytes) return reject(413)
    if (request.headers.expect) response.writeContinue()

    try {
      const body = await readBody(request)
      if (!body) return reject(413)
      const route = `${request.method} ${request.url}`
      const local = request.socket.remoteAddress === "127.0.0.1"
      if (local && route === "GET /stats") {
        return response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ tools, completions, held: held.size }))
      }
      if (local && (route === "POST /hold" || route === "POST /release")) {
        if (route === "POST /hold") hold ??= setTimeout(release, 30_000).unref()
        else release()
        return response.writeHead(204).end()
      }
      if (route !== "POST /tools/check-progress" && route !== "POST /v1/chat/completions") {
        return reject(404)
      }

      const input: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body))
      if (route === "POST /tools/check-progress") {
        const { steps } = validateProgressArguments(input)
        tools++
        return response
          .writeHead(200, { "content-type": "text/plain" })
          .end(`Validated ${steps.length} steps`)
      }
      await stream(response, input)
    } catch {
      if (response.headersSent || response.destroyed) response.destroy()
      else reject(400)
    }
  }

  const server = createServer(
    { requestTimeout: 5_000, headersTimeout: 5_000, connectionsCheckingInterval: 1_000 },
    handle,
  )
  // Keep the header byte cap, but never silently truncate duplicate Authorization fields.
  server.maxHeadersCount = 0
  server.maxConnections = 64
  server.maxRequestsPerSocket = 1
  server.setTimeout(35_000)
  server.on("checkContinue", handle)
  server.on("close", release)
  return server
}
