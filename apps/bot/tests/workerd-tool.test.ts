import { BACKGROUND_CONTEXT as context, withCancel } from "@earendil-works/chord/context"
import { OutputBuffer } from "@earendil-works/chord/output"
import { createModels } from "@earendil-works/pi-ai/models"
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux"
import {
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  type ToolExecutionApi,
  type ToolRegistration,
} from "@earendil-works/pi-durable"
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node"
import { Type } from "typebox"
import { afterEach, expect, it, vi } from "vitest"
import { ToolHost } from "../src/agent/bridge/tool-host.js"
import { ToolCommitUnconfirmed, type ToolPost } from "../src/agent/bridge/tool-protocol.js"
import { remoteToolExecute } from "../src/agent/bridge/tool-worker.js"
import { livePendingRequest } from "../src/agent/durable/live-pending.js"
import {
  BotSessionDoc,
  OutboxDoc,
  ProjectBindingDoc,
  SceneBindingDoc,
  SceneConversationDoc,
} from "../src/agent/durable/state.js"

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const close of cleanup.splice(0).reverse()) await close()
})

function bridge(execute: ToolRegistration["execute"]) {
  const models = createModels()
  const authorize = vi.fn<(name: string) => void>()
  const tool = defineTool({
    name: "fixture",
    description: "test",
    parameters: Type.Object({}),
    outputLimits: { retain: "tail", maxBytes: 32, maxLines: 2 },
    replay: "unsafe",
    execute,
  })
  const host = new ToolHost({ lookup: () => tool, models, authorize })
  cleanup.push(() => host.close())
  const post = vi.fn<ToolPost>(async (op, data, signal, scope) => {
    // Exercise a real JSON boundary, including detached drafts and omitted undefined fields.
    return host.handle(
      op,
      JSON.parse(JSON.stringify(data)),
      signal ?? new AbortController().signal,
      scope,
    )
  })
  return { tool, models, post, host, authorize, execute: remoteToolExecute(tool.name, post) }
}

it("runs the tool once through Pi SQLite and commits only after its callback succeeds", async () => {
  const ran = vi.fn()
  const marker = new Error("rollback")
  const { models, post, tool, execute } = bridge(async (_args, api, ctx) => {
    const ref = (await api.agent(ctx)).model
    if (!ref || !api.models.getModel(ref.provider, ref.modelId)) throw new Error("no model")
    await expect(
      api.commit(async (tx) => {
        const pending = await livePendingRequest(tx, api)
        if (!pending) throw new Error("no pending input")
        pending.canvasId = "discarded"
        ;(await tx.doc(SceneBindingDoc, "rollback", null)).sceneId = "discarded"
        throw marker
      }, ctx),
    ).rejects.toBe(marker)
    await expect(api.commit((tx) => tx.doc(BotSessionDoc), ctx)).rejects.toThrow("Unsupported")
    const result = await api.commit(async (tx) => {
      const pending = await livePendingRequest(tx, api)
      if (!pending) throw new Error("no pending input")
      expect(pending.canvasId).toBeUndefined()
      expect(pending.content).toBeUndefined()
      expect((await tx.doc(OutboxDoc)).pending).toHaveLength(1)
      expect((await tx.doc(OutboxDoc)).pending[0]).toBe(pending)
      const submission = await tx.submissionByRequest(api.conversationId, pending.requestId)
      expect(submission?.status).toBe("placed")
      const project = await tx.doc(ProjectBindingDoc, "key", {})
      delete project.retryReference
      project.projectId = "project"
      ;(await tx.doc(SceneBindingDoc, "scene", null)).sceneId = "canvas"
      ;(await tx.doc(SceneConversationDoc, api.conversationId, "topic", null)).sceneIds.push(
        "canvas",
      )
      delete pending.openingCanvas
      pending.canvasId = "canvas"
      return marker // Non-JSON return values stay on Node.
    }, ctx)
    ran(result)
    return { output: [{ type: "text", text: "done" }] }
  })
  const faux = fauxProvider()
  models.setProvider(faux.provider)
  const registry = createRegistry()
  registry.install(defineExtension({ name: "test", tools: [{ ...tool, execute }] }))
  const harness = await Harness.open(
    await openNodeSqliteStorage(":memory:"),
    { models, registry },
    context,
  )
  cleanup.push(() => harness.close(context))
  const model = faux.getModel()
  const root = await harness.root(context, {
    agent: { model: { provider: model.provider, modelId: model.id } },
  })
  await root.commit(async (tx) => {
    const request = {
      conversationId: root.id,
      requestId: "input",
      delivery: { sourceMessageId: 1, mode: "default" as const },
      content: "private",
      openingCanvas: true as const,
    }
    ;(await tx.doc(OutboxDoc)).pending.push(request, {
      ...request,
      conversationId: 2 as typeof root.id,
    })
    await tx.doc(ProjectBindingDoc, "key", { retryReference: "old" })
  }, context)
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall(tool.name, {}), { stopReason: "toolUse" }),
    fauxAssistantMessage("done"),
  ])
  const submission = await root.submit(
    { type: "input", requestId: "input", content: "test" },
    context,
  )
  await submission.wait(context)
  expect(ran).toHaveBeenCalledExactlyOnceWith(marker)
  expect(post.mock.calls.filter(([op]) => op === "tool.start")).toHaveLength(1)
  expect(await harness.snapshot(SceneBindingDoc, "rollback", context)).toBeUndefined()
  expect(await harness.snapshot(ProjectBindingDoc, "key", context)).toEqual({
    projectId: "project",
  })
  expect(await harness.snapshot(SceneBindingDoc, "scene", context)).toEqual({ sceneId: "canvas" })
  expect(await harness.snapshot(SceneConversationDoc, root.id, "topic", context)).toEqual({
    sceneIds: ["canvas"],
  })
  const pending = (await harness.snapshot(OutboxDoc, context))?.pending
  expect(pending?.[0]).toMatchObject({ canvasId: "canvas", content: "private" })
  expect(pending?.[0]).not.toHaveProperty("openingCanvas")
  expect(pending?.[1]).toMatchObject({ openingCanvas: true })
})

const scope = { conversationId: 1, taskId: 2, callId: "call" }
const minimalApi = { ...scope, agent: async () => ({}) } as unknown as ToolExecutionApi

it("retains shell output with Chord and preserves separate result and diagnostic channels", async () => {
  const { execute } = bridge(async (_, api) => {
    api.output("first\nsecond\n")
    api.output(new TextEncoder().encode("third\n"))
    api.diagnostic({ severity: "info", code: "full_output", message: "saved" })
    return {
      structuredOutput: api.retainedOutput(),
      details: { ok: true },
      control: { terminate: true },
    }
  })
  const outputWindow = { maxBytes: 32, maxLines: 2, minIntervalMs: 100, bytesPerSecond: 1024 }
  const output = new OutputBuffer({ ...outputWindow, retain: "tail" })
  const diagnostic = vi.fn()
  const result = await execute(
    {},
    { ...minimalApi, outputWindow, output: output.push.bind(output), diagnostic },
    context,
  )
  expect(result).toEqual({
    structuredOutput: { text: "second\nthird\n", truncated: true },
    details: { ok: true },
    control: { terminate: true },
  })
  expect(output.snapshot()).toEqual({ text: "second\nthird\n", droppedBytes: 6, droppedLines: 1 })
  expect(diagnostic).toHaveBeenCalledExactlyOnceWith({
    severity: "info",
    code: "full_output",
    message: "saved",
  })
})

it("binds one-use steps to the original invocation and stops at revocation", async () => {
  const ran = vi.fn()
  const { host, authorize } = bridge(async (_, api, ctx) => {
    await api.commit((tx) => tx.doc(OutboxDoc), ctx)
    ran()
    return {}
  })
  const start = { id: crypto.randomUUID(), name: "fixture", args: {} }
  const request = (op: string, data: unknown, owner = scope) =>
    host.handle(op, data, new AbortController().signal, owner)
  const first = (await (await request("tool.start", start)).json()) as { next: string }
  await expect(request("tool.start", start)).rejects.toThrow("Duplicate")
  const next = { ...start, next: first.next }
  await expect(request("tool.step", next, { ...scope, taskId: 3 })).rejects.toThrow("scope")
  const read = (await (await request("tool.step", next)).json()) as { next: string }
  await expect(request("tool.step", next)).rejects.toThrow("continuation")
  authorize.mockImplementation(() => {
    throw new Error("revoked")
  })
  await expect(request("tool.step", { ...start, next: read.next })).rejects.toThrow("revoked")
  expect(ran).not.toHaveBeenCalled()
})

it("aborts Node during a stalled request, including a tool between heartbeat polls", async () => {
  vi.useFakeTimers()
  const stopped = vi.fn()
  const { execute, post } = bridge(
    async (_, _api, ctx) =>
      new Promise((_, reject) => {
        ctx.abortSignal?.addEventListener("abort", () => {
          stopped()
          reject(new Error("cancelled"))
        })
      }),
  )
  const call = withCancel(context)
  const running = execute({}, minimalApi, call.context)
  await vi.advanceTimersByTimeAsync(20_001)
  expect(post.mock.calls.map(([op]) => op)).toEqual(["tool.start", "tool.step"])
  call.cancel()
  await expect(running).rejects.toThrow()
  expect(stopped).toHaveBeenCalledOnce()
})

it.each(["truncated response", "lost acknowledgement"])(
  "treats a %s as ambiguous without repeating the tool",
  async (fault) => {
    const error = vi.fn()
    const { post, tool } = bridge(async (_, api, ctx) => {
      try {
        await api.commit(async (tx) => {
          ;(await tx.doc(SceneBindingDoc, "id", null)).sceneId = "scene"
        }, ctx)
      } catch (cause) {
        error(cause)
      }
      return {}
    })
    const committed = vi.fn()
    const execute = remoteToolExecute(tool.name, async (...args) => {
      if (args[0] === "tool.step" && committed.mock.calls.length)
        throw new Error("lost acknowledgement")
      const response = await post(...args)
      if (fault === "truncated response" && response.status === 200) {
        const message = (await response.clone().json()) as { kind: string }
        if (message.kind === "apply") return new Response("{")
      }
      return response
    })
    const api = {
      ...minimalApi,
      commit: async (change) => {
        const value = await change({ doc: async () => ({ sceneId: null }) } as never)
        committed()
        return value
      },
    } satisfies ToolExecutionApi
    await expect(execute({}, api, context)).rejects.toThrow()
    expect(committed).toHaveBeenCalledTimes(fault === "truncated response" ? 0 : 1)
    expect(post.mock.calls.filter(([op]) => op === "tool.start")).toHaveLength(1)
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.any(ToolCommitUnconfirmed))
  },
)
