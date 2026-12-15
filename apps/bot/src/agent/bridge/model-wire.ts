import type { JsonObject } from "@earendil-works/pi-ai"
import { z } from "zod"

export const frameBytes = 4 * 1024 * 1024
export const streamBytes = 64 * 1024 * 1024

const reasoning = z.enum(["minimal", "low", "medium", "high", "xhigh", "max"])
export const requestOptions = z.strictObject({
  reasoning: reasoning.optional(),
  sessionId: z.uuid(),
  cacheRetention: z.literal("none").optional(),
  maxTokens: z.int().positive().optional(),
})

export const text = z.object({
  type: z.literal("text"),
  text: z.string(),
  textSignature: z.string().optional(),
})
const thinking = z.object({
  type: z.literal("thinking"),
  thinking: z.string(),
  thinkingSignature: z.string().optional(),
  redacted: z.boolean().optional(),
})
const toolCall = z.object({
  type: z.literal("toolCall"),
  id: z.string(),
  name: z.string(),
  arguments: z.custom<JsonObject>(
    (value) => value !== null && typeof value === "object" && !Array.isArray(value),
  ),
  thoughtSignature: z.string().optional(),
  namespace: z.string().optional(),
  argumentsError: z.string().optional(),
})
const counts = {
  input: z.number(),
  output: z.number(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
}

// Only Pi transcript fields cross the boundary. In particular, no diagnostic payloads,
// deferred provider handles, raw errors or private adapter state from live partials.
export const assistant = z.object({
  role: z.literal("assistant"),
  content: z.array(z.discriminatedUnion("type", [text, thinking, toolCall])),
  api: z.string(),
  provider: z.string(),
  model: z.string(),
  responseModel: z.string().optional(),
  responseId: z.string().optional(),
  providerThinkingLevel: z.string().optional(),
  thinkingLevel: reasoning.or(z.literal("off")).optional(),
  usage: z.object({
    ...counts,
    cacheWrite1h: z.number().optional(),
    reasoning: z.number().optional(),
    imageOutput: z.number().optional(),
    totalTokens: z.number(),
    cost: z.object({ ...counts, total: z.number(), totalFromProvider: z.boolean().optional() }),
  }),
  stopReason: z.enum(["pending", "stop", "length", "toolUse", "error", "aborted"]),
  endTurn: z.boolean().optional(),
  timestamp: z.number(),
  durationMs: z.number().optional(),
})
const index = z.int().nonnegative()
// A live partial grows with every token. Send deltas once, not a quadratic series of
// snapshots. Start/end snapshots retain opaque signatures and final argument objects.
export const frame = z.discriminatedUnion("type", [
  z.object({ type: z.literal("start"), partial: assistant }),
  z.object({
    type: z.enum(["text_start", "thinking_start", "toolcall_start"]),
    contentIndex: index,
    partial: assistant,
  }),
  z.object({
    type: z.enum(["text_delta", "thinking_delta", "toolcall_delta"]),
    contentIndex: index,
    delta: z.string(),
  }),
  z.object({
    type: z.enum(["text_end", "thinking_end"]),
    contentIndex: index,
    content: z.string(),
    partial: assistant,
  }),
  z.object({ type: z.literal("toolcall_end"), contentIndex: index, toolCall, partial: assistant }),
  z.object({
    type: z.literal("done"),
    reason: z.enum(["stop", "length", "toolUse"]),
    message: assistant.extend({ rawStopReason: z.string().optional() }),
  }),
  z.object({
    type: z.literal("error"),
    reason: z.enum(["error", "aborted"]),
    error: assistant.extend({
      errorMessage: z.enum([
        "Model request failed",
        "Service unavailable",
        "Context length exceeded",
        "Aborted",
      ]),
    }),
  }),
])
export type Frame = z.infer<typeof frame>
