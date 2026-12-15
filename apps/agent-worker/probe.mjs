import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { setTimeout as delay } from "node:timers/promises"

const token = await readFile("/app/token", "utf8")
const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" }
const agent = "http://agent:8787"
const host = "http://host:8080"
const timeout = AbortSignal.timeout(45000)

async function until(check) {
  for (let i = 0; i < 150; i++) {
    if (await check()) return
    await delay(100)
  }
  throw new Error(`Timed out: ${check.name}`)
}

async function control(path) {
  const response = await fetch(`http://127.0.0.1:8080${path}`, {
    method: path === "/stats" ? "GET" : "POST",
    headers,
    signal: timeout,
  })
  assert.ok(response.ok)
  if (path === "/stats") return response.json()
}

function chat(chatId, command) {
  return fetch(`${agent}/chats/${chatId}`, {
    method: "POST",
    headers,
    body: JSON.stringify(command),
    signal: timeout,
  })
}

async function answer(chatId, command, history) {
  const response = await chat(chatId, command)
  assert.equal(response.status, 200)
  const events = (await response.text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
  const final = events.at(-1)
  assert.equal(final.type, "answer", JSON.stringify(final))
  assert.equal(final.text, `Validated 1 steps | ${history}`)
  assert.match(final.checkpoint, /^\d+:\d+$/)
  return final
}

async function pending(command) {
  const response = await chat(7, command)
  assert.equal(response.status, 200)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let text = ""
  while (!text.includes("\n")) {
    const chunk = await reader.read()
    assert.ok(!chunk.done)
    text += chunk.value
  }
  assert.deepEqual(JSON.parse(text), { type: "partial", text: "Validated 1 steps" })
  return reader
}

const first = { op: "submit", requestId: "a", text: "文" }
const recovery = { op: "submit", requestId: "recover", text: "recover" }

if (process.argv[2] === "before") {
  await until(async function hostReady() {
    return control("/stats").then(
      () => true,
      () => false,
    )
  })
  await until(async function agentReady() {
    return fetch(`${agent}/ready`, { headers, signal: timeout }).then(
      (r) => r.ok,
      () => false,
    )
  })
  assert.equal((await fetch(`${agent}/ready`, { signal: timeout })).status, 401)
  assert.equal(
    (await fetch(`${host}/tools/check-progress`, { method: "POST", signal: timeout })).status,
    401,
  )
  assert.equal((await fetch(`${host}/stats`, { headers, signal: timeout })).status, 404)
  assert.equal((await chat(7, { ...first, text: "x".repeat(9000) })).status, 400)
  const initial = await answer(7, first, "文")
  assert.deepEqual(await answer(7, first, "文"), initial)
  assert.equal((await chat(7, { ...first, text: "wrong" })).status, 409)
  assert.deepEqual(await control("/stats"), { tools: 1, completions: 2, held: 0 })
  await answer(-7, { ...first, text: "other" }, "other")
  await answer(7, { op: "submit", requestId: "b", text: "next" }, "文,next")
  const branch = await chat(7, { op: "fork", requestId: "a" })
  assert.equal(branch.status, 200)
  const { conversation } = await branch.json()
  await answer(7, { op: "submit", requestId: "c", text: "fork", conversation }, "文,fork")
  assert.equal((await chat(-7, { ...first, conversation })).status, 404)
  console.log(
    "Authenticated RPC, native tool, chat isolation, deduplication and checkpoint fork passed",
  )

  await control("/hold")
  const reader = await pending({ op: "submit", requestId: "stop", text: "stop" })
  assert.equal((await chat(7, recovery)).status, 409)
  assert.equal((await chat(7, { op: "cancel", requestId: "a" })).status, 409)
  assert.equal((await chat(7, { op: "cancel", requestId: "stop" })).status, 204)
  let result = ""
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    result += value
  }
  assert.deepEqual(JSON.parse(result), { type: "unanswered", reason: "aborted" })
  await until(async function cancelled() {
    const { tools, completions, held } = await control("/stats")
    return tools === 5 && completions === 10 && held === 0
  })
  console.log("Partial answer, busy rejection and scoped cancellation passed")

  const stream = await pending(recovery)
  await stream.cancel()
  assert.deepEqual(await control("/stats"), { tools: 6, completions: 12, held: 1 })
  console.log("Turn suspended mid-stream; ready for forced restart")
} else {
  // No chat request may wake the object before the recovery alarm proves it ran.
  await until(async function alarm() {
    const { held, completions } = await control("/stats")
    return held === 1 && completions === 13
  })
  await control("/release")
  await answer(7, recovery, "文,next,stop,recover")
  assert.deepEqual(await control("/stats"), { tools: 6, completions: 13, held: 0 })
  console.log("Alarm resumed the interrupted turn without repeating the completed tool")
}
