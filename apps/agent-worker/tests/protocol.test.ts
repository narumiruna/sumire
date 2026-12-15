import { randomBytes } from "node:crypto"
import { expect, it } from "vitest"
import { authorized, parseCommand, readBounded } from "../src/protocol.js"

const input = { op: "submit", requestId: "message-7", text: "你好" }
function parse(body: unknown) {
  return parseCommand(
    new Request("http://agent/chats/1", { method: "POST", body: JSON.stringify(body) }),
  )
}

it("fails closed on missing, malformed or different peer credentials", () => {
  const token = randomBytes(32).toString("hex")
  const header = `Bearer ${token}`
  expect(authorized(token, header)).toBe(true)
  expect(authorized(token, null)).toBe(false)
  expect(authorized(token, `${header}, ${header}`)).toBe(false)
  expect(authorized("", "Bearer ")).toBe(false)
  expect(authorized(randomBytes(32).toString("hex"), header)).toBe(false)
})

it("only accepts scoped commands with safe identifiers and bounded nonblank text", async () => {
  expect(await parse(input)).toEqual(input)
  for (const change of [
    { op: "other" },
    { op: "cancel" },
    { text: " \n " },
    { text: "a".repeat(2049) },
    { requestId: "" },
    { requestId: "a/b" },
    { requestId: "a".repeat(65) },
    { conversation: 0 },
    { conversation: -1 },
    { conversation: "1" },
    { conversation: Number.MAX_SAFE_INTEGER + 1 },
    { chatId: 2 },
    { tool: "other" },
  ]) {
    await expect(parse({ ...input, ...change })).rejects.toThrow()
  }
})

it("counts bytes across chunks, decodes split UTF-8 and rejects incomplete sequences", async () => {
  const bytes = new TextEncoder().encode("文")
  const chunks = (length: number) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 1))
        controller.enqueue(bytes.slice(1, length))
        controller.close()
      },
    })
  expect(await readBounded(chunks(3), 3)).toBe("文")
  await expect(readBounded(chunks(3), 2)).rejects.toThrow("Body too large")
  await expect(readBounded(chunks(2), 3)).rejects.toThrow()
})

it("cancels a stalled reader without admitting a valid prefix", async () => {
  const abort = new AbortController()
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{}"))
    },
    cancel() {
      cancelled = true
    },
  })
  const read = readBounded(body, 10, abort.signal)
  abort.abort()
  await expect(read).rejects.toThrow()
  expect(cancelled).toBe(true)
})
