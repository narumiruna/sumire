import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Model,
  Models,
  ProviderStreams,
} from "@earendil-works/pi-ai"
import { createModels, createProvider } from "@earendil-works/pi-ai/models"
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream"
import { ToolCallArgumentsStream } from "@earendil-works/pi-ai/utils/streaming-json"
import {
  CompactionTask,
  type ConversationId,
  GenerationTask,
  type Harness,
  LiveDoc,
  ProviderDoc,
} from "@earendil-works/pi-durable"
import { type Frame, frame, frameBytes, requestOptions, streamBytes } from "./model-wire.js"

type Post = (op: string, data: unknown, signal?: AbortSignal) => Promise<Response>

/** Allowlist only the selected catalog fields needed by Pi in the Worker. */
export function publicModel(model: Model<Api>): Model<Api> {
  const { id, provider, api, input, inputLimits, reasoning, contextWindow, maxTokens, cost } = model
  return {
    id,
    provider,
    api,
    name: id,
    baseUrl: "",
    input,
    inputLimits,
    reasoning,
    contextWindow,
    maxTokens,
    cost,
  }
}

/** Both generation and compaction pass the conversation's persisted provider UUID.
 * Match only live invocations, not a mutable "current chat" or historical branches. */
export async function modelConversation(harness: Harness, data: unknown): Promise<ConversationId> {
  if (!data || typeof data !== "object" || !("options" in data))
    throw new Error("Missing model session")
  const { sessionId: id, cacheRetention } = requestOptions.parse(data.options)
  const summary = cacheRetention === "none"
  const kind = summary ? CompactionTask.definition.name : GenerationTask.definition.name
  const matches = new Set<ConversationId>()
  for (const { record, state } of (await harness.inspect(context)).tasks) {
    if (state.kind !== "running" || record.abortRequested || record.kind !== kind) continue
    const { conversationId } = record
    if ((await harness.snapshot(ProviderDoc, conversationId, context))?.sessionId !== id) continue
    // Only a blocking compaction belongs to a generation. Manual/background tasks
    // must never borrow permission from a different run in the same conversation.
    const run = (await harness.snapshot(LiveDoc, conversationId, context))?.run
    if (run?.inputs.length && run.taskId === (summary ? record.owner : record.id))
      matches.add(conversationId)
  }
  const [conversation] = matches
  if (matches.size !== 1 || conversation === undefined) throw new Error("Unbound model session")
  return conversation
}

function failure(
  model: Model<Api>,
  reason: "aborted" | "error",
  errorMessage: string,
): AssistantMessageEvent {
  const counts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  return {
    type: "error",
    reason,
    error: {
      role: "assistant",
      api: model.api,
      provider: model.provider,
      model: model.id,
      content: [],
      usage: { ...counts, totalTokens: 0, cost: { ...counts, total: 0 } },
      stopReason: reason,
      errorMessage,
      timestamp: Date.now(),
    },
  }
}

// Check the byte limits before decoding, including when a frame spans many chunks.
async function* frames(response: Response, signal?: AbortSignal): AsyncGenerator<Frame> {
  if (!response.body) throw new Error("Missing model stream")
  const reader = response.body.getReader()
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal?.addEventListener("abort", cancel, { once: true })
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false })
  let total = 0
  let size = 0
  let line = ""
  try {
    for (;;) {
      signal?.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > streamBytes) throw new Error("Model stream limit")
      for (let start = 0; start < value.length; ) {
        const end = value.indexOf(10, start)
        const part = value.subarray(start, end < 0 ? value.length : end)
        size += part.byteLength
        if (size >= frameBytes) throw new Error("Model frame limit")
        line += decoder.decode(part, { stream: end < 0 })
        if (end < 0) break
        yield frame.parse(JSON.parse(line))
        size = 0
        line = ""
        start = end + 1
      }
    }
    if (size) throw new Error("Truncated model frame")
  } finally {
    signal?.removeEventListener("abort", cancel)
    cancel()
    reader.releaseLock()
  }
}

async function relay(
  model: Model<Api>,
  post: Post,
  data: unknown,
  signal: AbortSignal | undefined,
  emit: (event: AssistantMessageEvent) => void,
) {
  try {
    signal?.throwIfAborted()
    const response = await post("model", data, signal)
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status >= 500 || response.status === 429) throw new Error("Model unavailable")
      return emit(failure(model, "error", "Model request rejected"))
    }
    const argumentsByIndex = new Map<number, ToolCallArgumentsStream>()
    let partial: AssistantMessage | undefined
    let terminal: AssistantMessageEvent | undefined
    for await (const event of frames(response, signal)) {
      if (terminal) throw new Error("Trailing model event")
      if (event.type === "done" || event.type === "error") {
        const message = event.type === "done" ? event.message : event.error
        if (message.stopReason !== event.reason) throw new Error("Invalid model stop reason")
        terminal = event
      } else if ("partial" in event) {
        partial = event.partial
        if (event.type === "toolcall_start")
          argumentsByIndex.set(event.contentIndex, new ToolCallArgumentsStream())
        if (event.type === "toolcall_end") argumentsByIndex.delete(event.contentIndex)
        // Providers mutate their live partial even while a start event is queued.
        if (event.type === "text_start" || event.type === "thinking_start") {
          const block = partial.content[event.contentIndex]
          if (block?.type === "text") block.text = ""
          if (block?.type === "thinking" && !block.redacted) block.thinking = ""
        }
        emit(event)
      } else {
        const block = partial?.content[event.contentIndex]
        const args = argumentsByIndex.get(event.contentIndex)
        if (!partial) throw new Error("Missing model partial")
        if (event.type === "text_delta" && block?.type === "text") block.text += event.delta
        else if (event.type === "thinking_delta" && block?.type === "thinking")
          block.thinking += event.delta
        else if (event.type === "toolcall_delta" && block?.type === "toolCall" && args)
          block.arguments = args.append(event.delta)
        else throw new Error("Unexpected model delta")
        emit({ ...event, partial })
      }
    }
    signal?.throwIfAborted()
    // Never commit an answer or schedule a tool until the terminal frame and EOF agree.
    if (!terminal) throw new Error("Missing terminal event")
    emit(terminal)
  } catch {
    emit(
      signal?.aborted
        ? failure(model, "aborted", "Aborted")
        : failure(model, "error", "Model stream was interrupted"),
    )
  }
}

export function createWorkerModelRuntime(selected: Model<Api>, post: Post): Models {
  const models = createModels()
  const model = publicModel(selected)
  const api: ProviderStreams = {
    stream() {
      throw new Error("Only simple model requests are supported")
    },
    streamSimple(requested, transcript, options) {
      if (
        requested.id !== model.id ||
        requested.provider !== model.provider ||
        requested.api !== model.api
      )
        throw new Error("Model not selected")
      const { sessionId, maxTokens, reasoning, cacheRetention, signal } = options ?? {}
      const data = {
        provider: model.provider,
        modelId: model.id,
        messages: transcript.messages,
        options: { sessionId, reasoning, maxTokens, cacheRetention },
      }
      const stream = createAssistantMessageEventStream()
      void relay(model, post, data, signal, (event) => stream.push(event)).finally(() =>
        stream.end(),
      )
      return stream
    },
  }
  models.setProvider(
    createProvider({
      id: model.provider,
      api,
      models: [model],
      auth: { apiKey: { name: "Host bridge", resolve: async () => ({ auth: {} }) } },
    }),
  )
  return models
}
