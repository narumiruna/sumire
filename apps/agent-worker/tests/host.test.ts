import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { request } from "node:http"
import { setTimeout as delay } from "node:timers/promises"
import { beforeEach, expect, it } from "vitest"
import { createHostServer } from "../host/server.js"

const token = randomBytes(32).toString("hex")
const authorization = `Bearer ${token}`
const tool = "/tools/check-progress"
const chat = "/v1/chat/completions"
const messages = [
  { role: "system", content: "not for output" },
  { role: "user", content: "prior" },
  { role: "assistant", content: "prior reply" },
  { role: "user", content: [{ type: "text", text: "現在" }] },
]
let origin: string

beforeEach(async () => {
  const server = createHostServer(token).listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Missing test address")
  origin = `http://127.0.0.1:${address.port}`
  return async () => {
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
  }
})

function post(path: string, body?: unknown) {
  return fetch(origin + path, {
    method: "POST",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

async function stats() {
  return (await fetch(`${origin}/stats`, { headers: { authorization } })).json()
}

async function choices(response: Response) {
  expect(response.headers.get("content-type")).toBe("text/event-stream")
  const frames = (await response.text()).trim().split("\n\n")
  expect(frames.pop()).toBe("data: [DONE]")
  return frames.map((frame) => JSON.parse(frame.slice("data: ".length)).choices[0])
}

it("rejects invalid startup tokens and requires one exact bearer before reading the tool body", async () => {
  expect(() => createHostServer("")).toThrow("Invalid host token")
  const client = request(origin + tool, { method: "POST" })
  client.setHeader("authorization", [authorization, authorization])
  client.setHeader("expect", "100-continue")
  let continued = false
  client.on("continue", () => {
    continued = true
  })
  client.flushHeaders()
  const [response] = await once(client, "response")
  response.resume()
  expect(response.statusCode).toBe(401)
  expect(continued).toBe(false)

  for (const path of [tool, chat, "/hold", "/release", "/stats"]) {
    const method = path === "/stats" ? "GET" : "POST"
    expect((await fetch(origin + path, { method })).status).toBe(401)
  }
  const wrong = await fetch(origin + tool, {
    method: "POST",
    headers: { authorization: `bearer ${token}` },
    body: JSON.stringify({ steps: [] }),
  })
  expect(wrong.status).toBe(401)
  expect(await stats()).toEqual({ tools: 0, completions: 0, held: 0 })
})

it("rejects oversized streamed bodies, malformed JSON, invalid steps and invalid turns", async () => {
  const client = request(origin + tool, { method: "POST", headers: { authorization } })
  client.write(Buffer.alloc(64 * 1024, 32))
  client.end("x")
  const [response] = await once(client, "response")
  response.resume()
  expect(response.statusCode).toBe(413)

  const malformed = await fetch(origin + tool, {
    method: "POST",
    headers: { authorization },
    body: "{",
  })
  expect(malformed.status).toBe(400)
  const step = { text: "Test", status: "in_progress" }
  const invalid = await post(tool, { steps: [step, step] })
  expect(invalid.status).toBe(400)
  expect(await invalid.text()).toBe("")
  expect((await post(chat, { model: "offline", messages: messages.slice(0, 3) })).status).toBe(400)
  expect((await post("/tools/other", {})).status).toBe(404)
  expect(await stats()).toEqual({ tools: 0, completions: 0, held: 0 })
})

it("streams the fixed tool call, validates its arguments and echoes only user history", async () => {
  const turns = await choices(await post(chat, { model: "offline", messages }))
  expect(turns[0].delta).toEqual({ role: "assistant" })
  expect(turns[2].finish_reason).toBe("tool_calls")
  const [call] = turns[1].delta.tool_calls
  expect(call.function.name).toBe("check_progress")
  const args = JSON.parse(call.function.arguments)
  expect(args).toEqual({ steps: [{ text: "Test", status: "completed" }] })
  const result = await post(tool, args)
  expect(result.headers.get("content-type")).toBe("text/plain")
  const content = await result.text()
  expect(content).toBe("Validated 1 steps")
  const start = performance.now()
  const final = await choices(
    await post(chat, {
      model: "offline",
      messages: [...messages, { role: "tool", content, tool_call_id: call.id }],
    }),
  )
  expect(performance.now() - start).toBeGreaterThanOrEqual(200)
  expect(final.map((part) => part.delta.content).filter(Boolean)).toEqual([
    content,
    " | prior,現在",
  ])
  expect(final.at(-1).finish_reason).toBe("stop")
  expect(await stats()).toEqual({ tools: 1, completions: 2, held: 0 })
  expect(await (await post(tool, { steps: [] })).text()).toBe("Validated 0 steps")
})

it("holds after the first partial, detaches a disconnected client and releases the rest", async () => {
  expect((await post("/hold")).status).toBe(204)
  const body = {
    model: "offline",
    messages: [...messages, { role: "tool", content: "Validated 1 steps" }],
  }
  const interrupted = await post(chat, body)
  const remaining = await post(chat, body)
  const reader = interrupted.body?.getReader()
  if (!reader) throw new Error("Missing stream")
  let partial = ""
  while (!partial.includes("Validated 1 steps")) {
    const { value, done } = await reader.read()
    expect(done).toBe(false)
    partial += new TextDecoder().decode(value)
  }
  expect(partial).not.toContain(" | ")
  await delay(300)
  expect(await stats()).toEqual({ tools: 0, completions: 2, held: 2 })
  await reader.cancel()
  await expect.poll(stats).toEqual({ tools: 0, completions: 2, held: 1 })
  expect((await post("/release")).status).toBe(204)
  expect((await choices(remaining)).at(-1).finish_reason).toBe("stop")
  expect(await stats()).toEqual({ tools: 0, completions: 2, held: 0 })
})
