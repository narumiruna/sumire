import { randomUUID } from "node:crypto"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { Grants, prepareGrants, verifyPending } from "../src/agent/bridge/grants.js"
import { AgentHost } from "../src/agent/bridge/host.js"
import { authenticated, decode, inputDigest } from "../src/agent/bridge/wire.js"
import { createSource } from "./workerd-migration-fixture.js"

const token = "01".repeat(32)
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
const packet = {
  instance: randomUUID(),
  sessionId: randomUUID(),
  epoch: 0,
  conversationId: 3,
  call: {
    method: "prompt",
    text: "question",
    waitForTurn: false,
    delivery: { sourceMessageId: 4, statusMessageId: 5, mode: "default" },
  },
}
const authorize = vi.fn()
const directoryId = randomUUID()
let dir: string
let grants: Grants
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sumire-grant-test-"))
  prepareGrants(dir, 7, directoryId, false)
  grants = new Grants(dir, 7, 2, "model-a")
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  grants.close()
  rmSync(dir, { recursive: true, force: true })
})

function permit() {
  const { requestId } = grants.issue(packet, authorize)
  if (!requestId) throw new Error("Missing permit")
  return { requestId, digest: inputDigest("question"), conversationId: 3 }
}

it("requires a single Node-issued permit matching the exact input and conversation", () => {
  const item = permit()
  expect(() => grants.admit({ ...item, requestId: randomUUID() })).toThrow()
  expect(() => grants.admit({ ...item, digest: inputDigest("substitution") })).toThrow()
  expect(() => grants.admit(item)).toThrow()
  expect(() => grants.admit({ ...permit(), conversationId: 4 })).toThrow()
  expect(() => grants.issue({ ...packet, requestId: item.requestId }, authorize)).toThrow()
  const valid = permit()
  grants.admit(valid)
  expect(() => grants.admit(valid)).toThrow()
  expect(() => grants.admit({ ...valid, digest: inputDigest("different") })).toThrow()
  const scope = { conversationId: 3, requests: [valid.requestId] }
  grants.check(scope)
  expect(() => grants.check({ ...scope, requests: [valid.requestId, item.requestId] })).toThrow()
  expect(() => grants.check({ ...scope, conversationId: 4 })).toThrow()
  expect(() => grants.check({ ...scope, requests: [] })).toThrow()
})

it("expires unused permits and rejects a changed sender's steer target", () => {
  vi.useFakeTimers()
  const expired = permit()
  vi.advanceTimersByTime(60_001)
  expect(() => grants.admit(expired)).toThrow()
  const item = permit()
  grants.admit(item)
  const steer = (messageId: number) => {
    const { requestId } = grants.issue(
      {
        ...packet,
        conversationId: 9,
        call: { method: "steerPending", text: "extra", messageId, delivery: packet.call.delivery },
      },
      authorize,
    )
    return { requestId, target: item.requestId, conversationId: 3, digest: inputDigest("extra") }
  }
  expect(() => grants.admit(steer(123))).toThrow()
  expect(() => grants.admit({ ...steer(5), conversationId: 9 })).toThrow()
  grants.admit(steer(5))
})

it("persists unsafe task claims and refuses another chat, epoch, model, or identity", () => {
  const item = permit()
  grants.admit(item)
  grants.claim(42)
  prepareGrants(dir, 7, directoryId, false)
  prepareGrants(dir, 7, directoryId, true)
  expect(() => prepareGrants(dir, 7, randomUUID(), false)).toThrow()
  expect(() => new Grants(dir, 8, 2, "model-a")).toThrow()
  for (const [epoch, model] of [
    [2, "model-a"],
    [3, "model-a"],
    [2, "model-b"],
  ] as const) {
    const resumed = new Grants(dir, 7, epoch, model)
    try {
      expect(() => resumed.claim(42)).toThrow()
      const check = () => resumed.check({ conversationId: 3, requests: [item.requestId] })
      if (epoch === 2 && model === "model-a") check()
      else expect(check).toThrow()
    } finally {
      resumed.close()
    }
  }
})

it("bootstraps only legacy pending grants and never rebuilds lost grants from the worker", async () => {
  const legacy = join(dir, "legacy.sqlite")
  const { outbox } = await createSource(legacy, "small")
  const pending = outbox?.pending[0]
  if (!pending) throw new Error("Missing legacy fixture")
  const source = new DatabaseSync(legacy, { readOnly: true })
  const id = randomUUID()
  const path = mkdtempSync(join(dir, "legacy-"))
  try {
    prepareGrants(path, 7, id, false, source)
    const state = { trustKey: "admin:7", pending: [pending] }
    verifyPending(path, 7, id, state)
    expect(() => verifyPending(path, 7, id, { ...state, trustKey: "admin:8" })).toThrow()
    const file = join(path, "authorizations.sqlite")
    const db = new DatabaseSync(file)
    db.exec("DELETE FROM grants")
    db.close()
    prepareGrants(path, 7, id, true, source)
    expect(() => verifyPending(path, 7, id, state)).toThrow()
    rmSync(file)
    expect(() => prepareGrants(path, 7, id, true, source)).toThrow()
    expect(existsSync(file)).toBe(false)
  } finally {
    source.close()
  }
})

it("requires the exact service token and enforces byte and UTF-8 bounds while streaming", async () => {
  expect(authenticated(token, `Bearer ${token}`)).toBe(true)
  for (const header of [
    null,
    "",
    `Bearer ${token} `,
    `Bearer ${token.slice(1)}`,
    `Bearer ${"00".repeat(32)}`,
  ])
    expect(authenticated(token, header)).toBe(false)
  const body = (...chunks: Uint8Array[]) =>
    new ReadableStream({
      start(c) {
        for (const chunk of chunks) c.enqueue(chunk)
        c.close()
      },
    })
  const data = Buffer.from('"試"')
  expect(await decode(body(data.subarray(0, 2), data.subarray(2)), 5)).toBe("試")
  await expect(decode(body(data.subarray(0, 2), data.subarray(2)), 4)).rejects.toThrow(/too large/)
  await expect(decode(body(Buffer.from([34, 255, 34])))).rejects.toThrow()
})

it("locks the full host inventory, rejects missing chats, and completes a lost reset ACK before admission", async () => {
  const one = new AgentHost(token, logger)
  const two = new AgentHost(token, logger)
  const three = new AgentHost(token, logger)
  const four = new AgentHost(token, logger)
  const seal = randomUUID()
  let failed = false
  const commands: string[] = []
  vi.stubGlobal("fetch", async (_url: string, req: RequestInit) => {
    const { op, data } = JSON.parse(String(req.body))
    commands.push(op)
    if (op === "reset" && !failed) {
      failed = true
      throw new Error("Lost ACK")
    }
    if (op !== "migrate") return new Response(null, { status: 204 })
    const { version, id, source, session } = data
    return Response.json({
      version,
      id,
      source,
      session,
      next: 0,
      seal: data.op === "begin" ? null : seal,
      recovery: { trustKey: "", pending: [] },
    })
  })
  try {
    await one.migrate(dir, [7])
    await expect(two.migrate(dir, [7])).rejects.toThrow(/locked/)
    expect(commands).toEqual(["detach", "migrate", "migrate"])
    await one.close()
    await expect(three.migrate(dir, [])).rejects.toThrow(/Missing registered/)
    await three.close()
    await four.migrate(dir, [7])
    await expect(four.reset(7)).rejects.toThrow(/Lost ACK/)
    await four.close()
    const recovered = new AgentHost(token, logger)
    try {
      await recovered.migrate(dir, [7])
      expect(commands.slice(-2)).toEqual(["reset", "reset"])
      expect(existsSync(join(dir, "7/durable"))).toBe(false)
    } finally {
      await recovered.close()
    }
  } finally {
    await Promise.all([one.close(), two.close(), three.close(), four.close()])
  }
})
