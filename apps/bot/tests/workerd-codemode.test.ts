import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { awaitWithContext, BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import { createModels } from "@earendil-works/pi-ai/models"
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux"
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable"
import { CodemodeStoreDoc } from "@earendil-works/pi-durable/codemode"
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node"
import { Type } from "typebox"
import { afterEach, describe, expect, it, vi } from "vitest"
import { type CodemodeCall, createRemoteSandbox } from "../src/agent/bridge/codemode.js"
import { CodemodeHost } from "../src/agent/bridge/codemode-node.js"
import { createDurableCodemode, guardDurableTool } from "../src/agent/durable/codemode.js"

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const binding = { conversationId: 1, taskId: 2, callId: "fixture" }
const wire = (data: unknown): unknown => JSON.parse(JSON.stringify(data))
function bridge(timeoutMs = 5_000) {
  const host = new CodemodeHost(timeoutMs)
  cleanups.push(() => host.close())
  const call = vi.fn<CodemodeCall>(async (op, data, signal, owner) => {
    signal.throwIfAborted()
    return wire(await host.call(op, wire(data), owner))
  })
  return { host, call }
}

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "sumire-remote-codemode-"))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const effect = vi.fn()
  const authorize = vi.fn()
  const policy = { generation: "original" }
  const generations = () => ({ mcp__math__increment: policy.generation })
  const open = async () => {
    const { call } = bridge()
    const registry = createRegistry()
    const tool = defineTool({
      name: "mcp__math__increment",
      description: "increment a number",
      parameters: Type.Object({ value: Type.Number() }),
      callers: ["tools"],
      replay: "unsafe",
      async execute({ value }, _api, execution) {
        effect(value)
        if (value === -1) await awaitWithContext(new Promise<never>(() => {}), execution)
        return { output: [{ type: "text", text: String(value + 1) }] }
      },
    })
    registry.install(
      defineExtension({
        name: "math",
        namespace: { name: "mcp__math", description: "arithmetic" },
        tools: [guardDurableTool(tool, "original", generations, authorize)],
      }),
    )
    registry.install(
      createDurableCodemode(
        5_000,
        () => harness,
        generations,
        () => ({ legacy: "mcp__math" }),
        async () => {},
        () => {},
        call,
      ),
    )
    const harness = await Harness.open(
      await openNodeSqliteStorage(path.join(directory, "fixture.sqlite")),
      { models, registry },
      context,
    )
    cleanups.push(() => harness.close(context))
    const model = faux.getModel()
    const root = await harness.root(context, {
      agent: { model: { provider: model.provider, modelId: model.id } },
    })
    const submit = async (code: string) => {
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("codemode", { code }), { stopReason: "toolUse" }),
        fauxAssistantMessage("done"),
      ])
      return root.submit(
        { type: "input", content: "test", requestId: crypto.randomUUID() },
        context,
      )
    }
    return {
      harness,
      call,
      submit,
      store: () => harness.snapshot(CodemodeStoreDoc, root.id, context),
    }
  }
  return { open, effect, policy, authorize }
}

describe("remote QuickJS with Worker-owned Pi Durable", () => {
  it("preserves discovery aliases, fan-out, nested tool guards and atomic store writes", async () => {
    const { open, effect, authorize, policy } = await fixture()
    const { submit, call, store } = await open()
    const first = await submit(`
      const [ns, matches] = await Promise.all([describeNamespace('legacy'), searchTools('increment', {namespace:'legacy'})]);
      store('discovery', [ns.name, matches[0].name]);
      store('results', await Promise.all([1,2].map(value => tools.mcp__math__increment({value}))));`)
    await first.wait(context)
    expect(await store()).toEqual({
      values: { discovery: ["mcp__math", "mcp__math__increment"], results: ["2", "3"] },
    })
    expect(effect).toHaveBeenCalledTimes(2)
    expect(authorize).toHaveBeenCalledTimes(4)
    expect(call.mock.calls.filter(([op]) => op === "codemode.deliver")).toHaveLength(4)
    expect(call.mock.calls.at(-1)?.[0]).toBe("codemode.close")
    const owner = call.mock.calls[0]?.[3]
    expect(owner).toMatchObject({
      taskId: expect.any(Number),
      callId: expect.any(String),
      conversationId: expect.any(Number),
    })
    expect(call.mock.calls.every(([, , , binding]) => binding === owner)).toBe(true)
    policy.generation = "revoked"
    await (await submit(`store('results', []); await tools.mcp__math__increment({value:3})`)).wait(
      context,
    )
    expect(effect).toHaveBeenCalledTimes(2)
    expect((await store())?.values.results).toEqual(["2", "3"])
  })

  it("replays the Worker journal into a fresh Node VM without repeating interrupted unsafe effects", async () => {
    const { open, effect } = await fixture()
    const first = await open()
    const submission = await first.submit(`
      const completed = await tools.mcp__math__increment({value:1});
      try { await tools.mcp__math__increment({value:-1}); } catch { store('recovered', completed); }`)
    await vi.waitFor(() => expect(effect).toHaveBeenCalledWith(-1), { timeout: 3_000 })
    await first.harness.close(context)
    expect(first.call.mock.calls.at(-1)?.[0]).toBe("codemode.close")
    const next = await open()
    const pending = await next.harness.submission(submission.id, context)
    expect((await pending?.wait(context))?.status).toBe("done")
    expect(await next.store()).toEqual({ values: { recovered: "2" } })
    expect(effect.mock.calls).toEqual([[1], [-1]])
    const start = first.call.mock.calls[0]?.[1] as { deadline: number }
    expect(next.call.mock.calls[0]?.[1]).toMatchObject({ deadline: start.deadline })
  })

  it("enforces Node and script deadlines, retaining partial output, never late writes", async () => {
    const { call } = bridge(1_000)
    for (const timeoutMs of [700, 5_000]) {
      const sandbox = createRemoteSandbox(call, binding, Date.now() + 5_000)
      const run = sandbox.start(`store('bad',true); text('partial'); while (true) {}`, {
        startedAt: Date.now(),
        seed: 11,
        timeoutMs,
        onCall: vi.fn(),
      })
      const result = await run.result
      expect(result).toMatchObject({
        ok: false,
        error: { kind: "timeout" },
        output: [{ text: "partial" }],
      })
      expect(result).not.toHaveProperty("storeWrites")
      await sandbox.close()
    }
  })

  it("rejects a malformed batch before admitting any nested call", async () => {
    const sandbox = createRemoteSandbox(
      async () => [
        { type: "started", fingerprint: "fixture" },
        { type: "call", call: { id: 1, name: "publish", target: "tool" } },
        { type: "idle", issued: 1 },
      ],
      binding,
      Date.now() + 5_000,
    )
    const onCall = vi.fn()
    const run = sandbox.start("await tools.publish()", {
      startedAt: Date.now(),
      seed: 1,
      timeoutMs: 5_000,
      onCall,
    })
    expect(await run.result).toMatchObject({ ok: false, error: { kind: "sandbox" } })
    expect(onCall).not.toHaveBeenCalled()
    await sandbox.close()
  })

  it("fails a lost delivery without retrying or waiting for the pending long poll", async () => {
    const { call } = bridge()
    const send = vi.fn<CodemodeCall>(async (op, data, signal, owner) => {
      if (op === "codemode.deliver") throw new Error("connection lost")
      return call(op, data, signal, owner)
    })
    const sandbox = createRemoteSandbox(send, binding, Date.now() + 5_000)
    const run = sandbox.start("await tools.hold()", {
      startedAt: Date.now(),
      seed: 1,
      tools: [{ name: "hold" }],
      timeoutMs: 5_000,
      onCall: ({ id }) => run.deliver(1, Date.now(), id, { ok: true, value: 42 }),
    })
    expect(await run.result).toMatchObject({ ok: false, error: { kind: "sandbox" } })
    expect(send.mock.calls.filter(([op]) => op === "codemode.deliver")).toHaveLength(1)
    await sandbox.close()
  })

  it("cancels a blocked poll and prevents cross-chat and mismatched task access", async () => {
    const { host, call } = bridge()
    const other = bridge()
    const sandbox = createRemoteSandbox(call, binding, Date.now() + 5_000)
    const controller = new AbortController()
    const onIdle = vi.fn()
    const run = sandbox.start("await tools.hold()", {
      startedAt: Date.now(),
      seed: 1,
      tools: [{ name: "hold" }],
      signal: controller.signal,
      timeoutMs: 5_000,
      onCall: vi.fn(),
      onIdle,
    })
    await vi.waitFor(() => expect(onIdle).toHaveBeenCalled(), { timeout: 3_000 })
    const data = call.mock.calls[0]?.[1]
    await expect(host.call("codemode.start", data, binding)).rejects.toThrow("active")
    await expect(other.host.call("codemode.close", data, binding)).rejects.toThrow("Unknown")
    for (const changed of [{ taskId: 5 }, { conversationId: 6 }, { callId: "other" }])
      await expect(host.call("codemode.close", data, { ...binding, ...changed })).rejects.toThrow(
        "Unknown",
      )
    controller.abort()
    expect(await run.result).toMatchObject({ ok: false, error: { kind: "aborted" } })
    await sandbox.close()
    await expect(host.call("codemode.poll", data, binding)).rejects.toThrow("Unknown")
  })
})
