import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent"
import { z } from "zod"
import type { DurableAnswer } from "../durable/outbox.js"
import type { ResponseDelivery } from "../durable/state.js"

export const maxSessionBytes = 64 * 1024 * 1024
export const maxFrameBytes = 8 * 1024 * 1024
export const maxSessionMs = 30 * 60_000
export const replacedHeader = "x-sumire-session-replaced"

const id = z.int().positive()
const key = z.string().min(1).max(512)
export const deliverySchema = z.strictObject({
  sourceMessageId: id,
  statusMessageId: id.optional(),
  mode: z.enum(["default", "publish"]),
})
const actor = {
  userId: id,
  topicId: id.nullable(),
  attachmentThreadId: id.optional(),
}
const sceneAdmission = z.strictObject({
  ...actor,
  selection: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("reply"),
      checkpoint: key.optional(),
      messageId: id.optional(),
    }),
    z.strictObject({ kind: z.literal("none") }),
    z.strictObject({ kind: z.literal("private") }),
  ]),
})
const projectAdmission = z.strictObject({
  userId: id,
  topicId: id.optional(),
  replyToBotMessageId: id.optional(),
  checkpoint: key.optional(),
  projectId: key.optional(),
})
const text = z.string().max(maxFrameBytes)
const images = z
  .array(z.strictObject({ type: z.literal("image"), data: z.string(), mimeType: key }))
  .max(100)
  .optional()

// This is the entire dispatch table. In particular, no supplied string is used
// to look up a member of a DurableSession (or of its Harness).
const call = z.discriminatedUnion("method", [
  z.strictObject({
    method: z.literal("prompt"),
    text,
    images,
    delivery: deliverySchema.optional(),
    sceneAdmission: sceneAdmission.optional(),
    projectAdmission: projectAdmission.optional(),
    waitForTurn: z.boolean(),
  }),
  z.strictObject({
    method: z.literal("steerPending"),
    messageId: id,
    text,
    delivery: deliverySchema,
    images,
    sceneActor: z.strictObject({ ...actor, hasReply: z.boolean() }).optional(),
    projectAdmission: projectAdmission.optional(),
  }),
  z.strictObject({ method: z.enum(["steer", "followUp"]), text, images }),
  z.strictObject({
    method: z.literal("appendPassiveContext"),
    text,
    messageId: id.optional(),
    observe: z.boolean(),
  }),
  z.strictObject({ method: z.enum(["hasCheckpoint", "restoreBranch"]), checkpoint: key }),
  z.strictObject({
    method: z.literal("createConversation"),
    checkpoint: key.optional(),
    purpose: z.enum(["article", "reply"]).optional(),
  }),
  z.strictObject({ method: z.enum(["resolvePendingReply", "hasPendingStatus"]), messageId: id }),
  z.strictObject({
    method: z.literal("acknowledge"),
    requestId: key,
    delivered: z.array(id).max(10_000),
  }),
  z.strictObject({ method: z.literal("readResponseImage"), requestId: key, id: key }),
  z.strictObject({
    method: z.literal("recordResponseComponent"),
    requestId: key,
    component: key,
    messageId: id,
  }),
  z.strictObject({
    method: z.literal("inspectDurable"),
    query: z.strictObject({
      view: z.enum(["conversations", "tasks", "documents", "entries", "history"]),
      conversationId: id.optional(),
      taskId: id.optional(),
      scope: z.enum(["session", "conversation", "task"]).optional(),
      objectId: id.optional(),
      limit: id.max(100),
      cursor: z.string().max(4096).optional(),
    }),
  }),
  z.strictObject({
    method: z.enum([
      "hasPendingResponses",
      "assertResponseMediaAccess",
      "waitForIdle",
      "abort",
      "dispose",
      "recoverPending",
      "refreshState",
    ]),
  }),
])
export type SessionCall = z.infer<typeof call>
export const sessionRequest = z.strictObject({
  instance: z.uuid(),
  epoch: z.int().nonnegative(),
  sessionId: key,
  conversationId: id.optional(),
  childId: id.optional(),
  requestId: z.uuid().optional(),
  call,
})
export const sessionCallback = z.strictObject({ instance: z.uuid(), id: z.uuid(), ok: z.boolean() })

const state = z.strictObject({
  conversationId: id.optional(),
  streaming: z.boolean(),
  main: z.boolean(),
  checkpoint: key.nullable(),
  passive: z.array(z.string()),
})
export type SessionState = z.infer<typeof state>
export const snapshot = z.strictObject({
  instance: z.uuid(),
  epoch: z.int().nonnegative(),
  revision: id,
  sessionId: key,
  owner: state,
  child: state.optional(),
})
export type SessionSnapshot = z.infer<typeof snapshot>
export type SessionFrame =
  | { type: "event"; event: AgentSessionEvent }
  | { type: "accepted" | "queued" }
  | { type: "image"; data: string }
  | { type: "entry"; checkpoint: string }
  | { type: "wait"; id: string }
  | { type: "deliver"; id: string; answer: DurableAnswer; delivery: ResponseDelivery }
  | { type: "done"; state: SessionSnapshot; value?: unknown }
  | { type: "error"; status?: number; cancelled?: boolean }
