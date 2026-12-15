import { createHash } from "node:crypto"
import type { Api, AssistantMessageEvent, Model, Models } from "@earendil-works/pi-ai"
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow"
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry"
import { z } from "zod"
import { assistant, frame, frameBytes, requestOptions, streamBytes, text } from "./model-wire.js"

const input = z.array(
  z.discriminatedUnion("type", [
    text,
    z.object({ type: z.literal("image"), mimeType: z.string(), data: z.string() }),
  ]),
)
const tool = z.looseObject({
  name: z.string(),
  description: z.string(),
  parameters: z.custom<object>(
    (value) => value !== null && typeof value === "object" && !Array.isArray(value),
  ),
})

// The transport bounds the whole request. Only transcript data and Pi's generation
// and compaction options are accepted; never let a remote options bag reach an SDK.
const request = z.strictObject({
  provider: z.string(),
  modelId: z.string(),
  messages: z.array(
    z.discriminatedUnion("role", [
      assistant,
      z.object({ role: z.literal("user"), content: z.string().or(input), timestamp: z.number() }),
      z.object({
        role: z.literal("system"),
        content: z.string().or(z.array(text)),
        sections: z.record(z.string(), z.string().nullable()).optional(),
        toolsAdded: z.array(tool).optional(),
        toolsRemoved: z.array(z.object({ name: z.string() })).optional(),
        timestamp: z.number(),
      }),
      z.looseObject({
        role: z.literal("toolResult"),
        toolName: z.string(),
        toolCallId: z.string(),
        isError: z.boolean(),
        content: input,
        timestamp: z.number(),
      }),
    ]),
  ),
  options: requestOptions,
})

// Provider error bodies can contain credentials, headers and private URLs. Preserve
// Pi's classifications, not the original text. Harness still owns all retry decisions.
function encode(event: AssistantMessageEvent) {
  if (event.type === "error") {
    const errorMessage =
      event.reason === "aborted"
        ? "Aborted"
        : isContextOverflow(event.error)
          ? "Context length exceeded"
          : isRetryableAssistantError(event.error)
            ? "Service unavailable"
            : "Model request failed"
    event = { ...event, error: { ...event.error, errorMessage } }
  }
  return new TextEncoder().encode(`${JSON.stringify(frame.parse(event))}\n`)
}

/** One authorized chatModelRuntime call. The namespace belongs to the host, never the request. */
export function streamHostModel(
  model: Model<Api>,
  runtime: Pick<Models, "streamSimple">,
  data: unknown,
  signal: AbortSignal,
  namespace?: string,
): Response {
  const parsed = request.safeParse(data)
  if (!parsed.success) return new Response(null, { status: 400 })
  const { provider, modelId, messages, options } = parsed.data
  if (provider !== model.provider || modelId !== model.id)
    return new Response(null, { status: 403 })
  if (options.maxTokens !== undefined && model.maxTokens > 0 && options.maxTokens > model.maxTokens)
    return new Response(null, { status: 400 })
  if (signal.aborted) return new Response(null, { status: 499 })

  // Cache/continuation state on the host is shared across sessions, unlike the DOs.
  if (namespace !== undefined)
    options.sessionId = createHash("sha256")
      .update(`${namespace}\0${options.sessionId}`)
      .digest("hex")
  const stop = new AbortController()
  const active = AbortSignal.any([signal, stop.signal, AbortSignal.timeout(600_000)])
  let source: AsyncIterator<AssistantMessageEvent>
  try {
    source = runtime
      .streamSimple(model, { messages }, { ...options, maxRetries: 0, signal: active })
      [Symbol.asyncIterator]()
  } catch {
    // Admission and policy errors are synchronous. Do not relay details or retry them.
    return new Response(null, { status: 403 })
  }
  let total = 0
  let abort: () => void
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      abort = () => controller.error(new Error("Model request interrupted"))
      if (active.aborted) abort()
      else active.addEventListener("abort", abort, { once: true })
    },
    async pull(controller) {
      try {
        const result = await source.next()
        if (active.aborted) return
        if (result.done) {
          // No terminal event. The receiver will treat this as an interrupted attempt.
          active.removeEventListener("abort", abort)
          controller.close()
          return
        }
        const bytes = encode(result.value)
        total += bytes.byteLength
        if (bytes.byteLength > frameBytes || total > streamBytes)
          throw new Error("Model stream limit")
        controller.enqueue(bytes)
        if (result.value.type === "done" || result.value.type === "error") {
          active.removeEventListener("abort", abort)
          controller.close()
        }
      } catch {
        stop.abort()
      }
    },
    cancel() {
      stop.abort()
    },
  })
  return new Response(body, { headers: { "content-type": "application/x-ndjson" } })
}
