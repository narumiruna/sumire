import type { BoundedOutput } from "@earendil-works/chord/output"
import type { ToolDiagnostic, ToolExecutionResult } from "@earendil-works/pi-durable"
import { z } from "zod"

export type ToolScope = { conversationId: number; taskId: number; callId: string }
export type ToolPost = (
  op: string,
  data: unknown,
  signal: AbortSignal | undefined,
  scope: ToolScope,
) => Promise<Response>

export const toolTimeout = 70 * 60_000
export const commitTimeout = 20_000
export const maxSteps = 1024

/** A receipt may already be durable. Do not undo its external effects on a lost ack. */
export class ToolCommitUnconfirmed extends Error {
  constructor() {
    super("Tool commit acknowledgement was lost")
  }
}

const key = z.string().min(1).max(4096)
const read = z.discriminatedUnion("kind", [
  z.object({ kind: z.enum(["task", "live", "outbox"]) }),
  z.object({ kind: z.literal("submission"), id: z.int().positive() }),
  z.object({ kind: z.enum(["request", "project", "scene", "scenes"]), key }),
])
export type ToolRead = z.infer<typeof read>

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

// Writes name a document already read in this callback, never a user-selected path.
const change = z.object({
  index: z.int().nonnegative(),
  value: z.custom<Record<string, unknown>>(isObject),
})
export type ToolChange = z.infer<typeof change>
const output = z.object({
  text: z.string(),
  droppedLines: z.int().nonnegative(),
  droppedBytes: z.int().nonnegative(),
}) satisfies z.ZodType<BoundedOutput>
const diagnostic = z.object({
  severity: z.enum(["info", "warn", "error"]),
  code: z.string().optional(),
  message: z.string(),
}) satisfies z.ZodType<ToolDiagnostic>

// Each nonterminal reply carries a one-use continuation. The worker owns the
// transaction from commit through apply/rollback. Only then may Node continue.
export const toolReply = z.discriminatedUnion("kind", [
  z.object({ kind: z.enum(["wait", "commit", "rollback"]), next: z.uuid() }),
  z.object({ kind: z.literal("read"), next: z.uuid(), read }),
  z.object({ kind: z.literal("apply"), next: z.uuid(), changes: z.array(change).max(maxSteps) }),
  z.object({
    kind: z.literal("done"),
    output,
    diagnostics: z.array(diagnostic).max(256),
    result: z
      .custom<ToolExecutionResult>((value) => isObject(value) && !("kind" in value))
      .optional(),
    error: z.string().optional(),
  }),
])
export type ToolReply = z.infer<typeof toolReply>
