import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import type { AssistantMessageEvent, Models } from "@earendil-works/pi-ai"
import { createModels } from "@earendil-works/pi-ai/models"
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux"
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream"
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow"
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry"
import { createRegistry, Harness, LiveDoc, ProviderDoc } from "@earendil-works/pi-durable"
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory"
import { describe, expect, it, vi } from "vitest"
import {
  createWorkerModelRuntime,
  modelConversation,
  publicModel,
} from "../src/agent/bridge/model.js"
import { streamHostModel } from "../src/agent/bridge/model-host.js"
import { frameBytes } from "../src/agent/bridge/model-wire.js"

const secret = "host-only-test-value"
const sessionId = crypto.randomUUID()
const signal = new AbortController().signal
const model = {
  ...fauxProvider({
    models: [{ id: "test", reasoning: true, input: ["text", "image"], maxTokens: 8192 }],
  }).getModel(),
  headers: { authorization: secret },
  baseUrl: `https://${secret}.invalid`,
  name: secret,
  samplingParams: { private: secret },
}
const selected = publicModel(model)
const request = {
  provider: selected.provider,
  modelId: selected.id,
  messages: [],
  options: { sessionId },
}

function host(streamSimple: Models["streamSimple"]) {
  return createWorkerModelRuntime(selected, async (op, data, abort) => {
    expect(op).toBe("model")
    expect(JSON.stringify(data)).not.toContain(secret)
    return streamHostModel(
      model,
      { streamSimple },
      JSON.parse(JSON.stringify(data)),
      abort ?? signal,
      "42:epoch",
    )
  })
}

describe("workerd Pi model RPC", () => {
  it("preserves structured deltas, signatures, usage, tools and image inputs without exposing provider configuration", async () => {
    const call = {
      ...fauxToolCall("lookup", { nested: ["漢字", true, 7, null] }),
      thoughtSignature: "sig",
      namespace: "sandbox",
    }
    const message = fauxAssistantMessage(
      [{ ...fauxThinking("plan"), thinkingSignature: "thought" }, fauxText("hello 🌐"), call],
      { stopReason: "toolUse" },
    )
    message.usage = {
      ...message.usage,
      input: 14,
      output: 8,
      reasoning: 3,
      totalTokens: 22,
      cost: { ...message.usage.cost, total: 0.03, totalFromProvider: true },
    }
    const streamSimple = vi.fn<Models["streamSimple"]>(() => {
      const source = createAssistantMessageEventStream()
      const partial = {
        ...message,
        stopReason: "pending" as const,
        errorMessage: secret,
        diagnostics: [{ type: "test", timestamp: 0, details: { secret } }],
      }
      source.push({ type: "start", partial })
      source.push({ type: "thinking_start", contentIndex: 0, partial })
      source.push({ type: "thinking_delta", contentIndex: 0, delta: "plan", partial })
      source.push({ type: "thinking_end", contentIndex: 0, content: "plan", partial })
      source.push({ type: "text_start", contentIndex: 1, partial })
      source.push({ type: "text_delta", contentIndex: 1, delta: "hello 🌐", partial })
      source.push({ type: "text_end", contentIndex: 1, content: "hello 🌐", partial })
      source.push({ type: "toolcall_start", contentIndex: 2, partial })
      source.push({
        type: "toolcall_delta",
        contentIndex: 2,
        delta: JSON.stringify(call.arguments),
        partial,
      })
      source.push({ type: "toolcall_end", contentIndex: 2, toolCall: call, partial })
      source.push({ type: "done", reason: "toolUse", message })
      return source
    })
    const worker = host(streamSimple)
    expect(await worker.getAvailable()).toEqual([selected])
    expect(JSON.stringify(worker.getModels())).not.toContain(secret)
    expect((await worker.getAuth(selected))?.auth).toEqual({})
    const image = { type: "image" as const, data: "AQID", mimeType: "image/png" }
    const events = worker.streamSimple(
      selected,
      {
        systemPrompt: "instructions",
        tools: [{ name: "lookup", description: "test", parameters: { type: "object" } }],
        messages: [{ role: "user", content: [image], timestamp: 0 }],
      },
      {
        sessionId,
        reasoning: "high",
        apiKey: secret,
        headers: { authorization: secret },
        samplingParams: { metadata: secret },
      },
    )
    const received: AssistantMessageEvent[] = []
    for await (const event of events) received.push(structuredClone(event))
    expect(received.map(({ type }) => type)).toEqual([
      "start",
      "thinking_start",
      "thinking_delta",
      "thinking_end",
      "text_start",
      "text_delta",
      "text_end",
      "toolcall_start",
      "toolcall_delta",
      "toolcall_end",
      "done",
    ])
    expect(received[8]).toMatchObject({ partial: { content: message.content } })
    expect(await events.result()).toMatchObject(message)
    expect(JSON.stringify(received)).not.toContain(secret)
    expect(streamSimple).toHaveBeenCalledTimes(1)
    const [actual, transcript, options] = streamSimple.mock.calls[0] ?? []
    expect(actual).toBe(model)
    expect(transcript?.messages).toMatchObject([
      { role: "system", toolsAdded: [{ name: "lookup" }] },
      { role: "user", content: [image] },
    ])
    expect(options).toMatchObject({ reasoning: "high", maxRetries: 0 })
    expect(options?.sessionId).not.toBe(sessionId)
    expect(JSON.stringify(options)).not.toContain(secret)
  })

  it("rejects mismatched selections and arbitrary options before dispatch", async () => {
    const streamSimple = vi.fn<Models["streamSimple"]>()
    for (const data of [
      null,
      { ...request, provider: "other" },
      { ...request, modelId: "other" },
      { ...request, messages: [false] },
      { ...request, baseUrl: secret },
      ...[
        { sessionId: "\r\n" },
        { reasoning: "invalid" },
        { maxTokens: 8193 },
        { maxTokens: -1 },
        { headers: {} },
        { apiKey: secret },
        { samplingParams: {} },
        { env: {} },
        { transport: "sse" },
        { deferred: true },
        { maxRetries: 10 },
      ].map((extra) => ({ ...request, options: { sessionId, ...extra } })),
    ]) {
      expect(streamHostModel(model, { streamSimple }, data, signal).ok).toBe(false)
    }
    const result = await host(streamSimple).completeSimple(
      { ...selected, id: "other" },
      { messages: [] },
      { sessionId },
    )
    expect(result.stopReason).toBe("error")
    expect(streamSimple).not.toHaveBeenCalled()
  })

  it.each([
    ["503 upstream", true, false],
    ["insufficient_quota 429", false, false],
    ["context_length_exceeded", false, true],
  ] as const)(
    "keeps Pi's classification, not provider error text: %s",
    async (errorMessage, retry, overflow) => {
      const worker = host(() => {
        const events = createAssistantMessageEventStream()
        events.push({
          type: "error",
          reason: "error",
          error: fauxAssistantMessage([], {
            stopReason: "error",
            errorMessage: `${errorMessage}: ${secret}`,
          }),
        })
        return events
      })
      const error = await worker.completeSimple(selected, { messages: [] }, { sessionId })
      expect(error.stopReason).toBe("error")
      expect(JSON.stringify(error)).not.toContain(secret)
      expect(isRetryableAssistantError(error)).toBe(retry)
      expect(isContextOverflow(error)).toBe(overflow)
    },
  )

  it("keeps admission denial terminal and avoids returning error details", async () => {
    const worker = host(() => {
      throw new Error(secret)
    })
    const result = await worker.completeSimple(selected, { messages: [] }, { sessionId })
    expect(result.stopReason).toBe("error")
    expect(isRetryableAssistantError(result)).toBe(false)
    expect(JSON.stringify(result)).not.toContain(secret)
  })

  it("rejects missing, malformed, oversized and trailing frames even after a valid tool call", async () => {
    const message = fauxAssistantMessage(fauxToolCall("reject", {}), { stopReason: "toolUse" })
    const done = JSON.stringify({ type: "done", reason: "toolUse", message })
    for (const body of [
      "",
      "{}\n",
      done,
      `${done}\n${done}\n`,
      `${done}\n{`,
      "x".repeat(frameBytes),
    ]) {
      const worker = createWorkerModelRuntime(selected, async () => new Response(body))
      const result = await worker.completeSimple(selected, { messages: [] }, { sessionId })
      expect(result).toMatchObject({ stopReason: "error", content: [] })
      expect(isRetryableAssistantError(result)).toBe(true)
    }
    const worker = host(() => {
      const source = createAssistantMessageEventStream()
      source.push({ type: "start", partial: message })
      source.end()
      return source
    })
    expect(
      isRetryableAssistantError(
        await worker.completeSimple(selected, { messages: [] }, { sessionId }),
      ),
    ).toBe(true)
  })

  it("aborts only the disconnected or cancelled stream, including while the provider is idle", async () => {
    const pending: AbortSignal[] = []
    const streamSimple: Models["streamSimple"] = (_model, _ctx, options) => {
      if (!options?.signal) throw new Error("Missing abort signal")
      pending.push(options.signal)
      return createAssistantMessageEventStream()
    }
    const client = new AbortController()
    const worker = host(streamSimple)
    const first = worker.completeSimple(
      selected,
      { messages: [] },
      { sessionId, signal: client.signal },
    )
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    const disconnect = new AbortController()
    const second = streamHostModel(model, { streamSimple }, request, disconnect.signal)
    const third = streamHostModel(model, { streamSimple }, request, signal)
    client.abort()
    expect((await first).stopReason).toBe("aborted")
    expect(pending.map((item) => item.aborted)).toEqual([true, false, false])
    disconnect.abort()
    await expect(second.text()).rejects.toThrow()
    expect(pending.map((item) => item.aborted)).toEqual([true, true, false])
    await third.body?.cancel()
    expect(pending.map((item) => item.aborted)).toEqual([true, true, true])
  })

  it.each(["threshold", "overflow"])(
    "binds retries and %s compaction to the initiating request",
    async (trigger) => {
      const overflow = trigger === "overflow"
      const faux = fauxProvider({ models: [{ id: "test", contextWindow: overflow ? 64000 : 512 }] })
      const runtime = createModels()
      runtime.setProvider(faux.provider)
      const catalog = faux.getModel()
      const scopes: string[] = []
      let harness: Harness
      const models = createWorkerModelRuntime(publicModel(catalog), async (_op, data, abort) => {
        const id = await modelConversation(harness, data)
        const run = (await harness.snapshot(LiveDoc, id, context))?.run
        for (const input of run?.inputs ?? []) {
          const status = await (await harness.submission(input, context))?.status(context)
          scopes.push(`${id}:${status?.requestId}:${status?.status}`)
        }
        return streamHostModel(catalog, runtime, data, abort ?? signal)
      })
      harness = await Harness.open(
        new MemoryStorage(),
        {
          models,
          registry: createRegistry(),
          settings: {
            retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 },
            compaction: {
              enabled: true,
              keepRecentTokens: 1,
              reserveTokens: 400,
              backgroundTokens: 0,
            },
          },
        },
        context,
      )
      try {
        const agent = { model: { provider: catalog.provider, modelId: catalog.id } }
        const root = await harness.root(context, { agent })
        const other = await harness.createConversation(
          { agent, ownership: { kind: "ownerless" } },
          context,
        )
        faux.setResponses([
          fauxAssistantMessage([], { stopReason: "error", errorMessage: `503 ${secret}` }),
          fauxAssistantMessage("recovered"),
          ...(overflow
            ? [
                fauxAssistantMessage([], {
                  stopReason: "error",
                  errorMessage: "context_length_exceeded",
                }),
              ]
            : []),
          fauxAssistantMessage("summary"),
          fauxAssistantMessage("next"),
          fauxAssistantMessage("other"),
        ])
        for (const [index, conversation] of [root, root, other].entries()) {
          const submission = await conversation.submit(
            {
              type: "input",
              content: `${index} ${"question ".repeat(100)}`,
              requestId: `request-${index}`,
            },
            context,
          )
          expect(await submission.wait(context)).toMatchObject({ status: "done" })
        }
        expect(scopes).toEqual([
          ...Array(2).fill(`${root.id}:request-0:placed`),
          ...Array(overflow ? 3 : 2).fill(`${root.id}:request-1:placed`),
          `${other.id}:request-2:placed`,
        ])
        expect((await root.context(context)).head?.kind).toBe("pi.compaction")
        expect(faux.state.callCount).toBe(scopes.length)
        await harness.waitForIdle(context)
        const options = await harness.snapshot(ProviderDoc, root.id, context)
        await expect(modelConversation(harness, { options })).rejects.toThrow("Unbound")
      } finally {
        await harness.close(context)
      }
    },
  )
})
