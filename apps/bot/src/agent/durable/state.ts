import { randomUUID } from "node:crypto"

import type { JsonValue } from "@earendil-works/chord/json"
import {
  type ConversationId,
  defineDoc,
  defineDocFamily,
  type EntryId,
  type SubmissionId,
  type Tx,
} from "@earendil-works/pi-durable"
import type { ProjectAdmission, ProjectPreviewReceipt } from "../../three-projects/types.js"
import type { GeneratedMedia } from "./media.js"

export type BotSessionState = {
  sessionId: string
  activeConversation: number
  mainConversation: number
  trustKey: string
}

export function validateBotSessionState(value: unknown): BotSessionState {
  if (
    typeof value !== "object" ||
    value === null ||
    !("sessionId" in value) ||
    typeof value.sessionId !== "string" ||
    value.sessionId.length === 0 ||
    !("trustKey" in value) ||
    typeof value.trustKey !== "string" ||
    !("activeConversation" in value) ||
    typeof value.activeConversation !== "number" ||
    !Number.isSafeInteger(value.activeConversation) ||
    value.activeConversation <= 0 ||
    !("mainConversation" in value) ||
    typeof value.mainConversation !== "number" ||
    !Number.isSafeInteger(value.mainConversation) ||
    value.mainConversation <= 0
  )
    throw new Error("Invalid sumire.session state")
  return value as BotSessionState
}

export const BotSessionDoc = defineDoc({
  checkpointWhen: () => false,
  kind: "sumire.session",
  version: 2,
  scope: "session",
  initial: (): BotSessionState => ({
    sessionId: randomUUID(),
    activeConversation: 1,
    mainConversation: 1,
    trustKey: "",
  }),
  migrate: (value, fromVersion): BotSessionState => {
    if (fromVersion !== 1) throw new Error("Unsupported sumire.session version")
    return validateBotSessionState({ ...value, mainConversation: value.activeConversation })
  },
})

export type ConversationPurpose = "main" | "article" | "reply"

export const ConversationPurposeDoc = defineDoc({
  checkpointWhen: () => false,
  kind: "sumire.conversation",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ purpose: "main" as ConversationPurpose }),
})

export const ProgressDoc = defineDoc({
  checkpointWhen: () => false,
  kind: "sumire.progress",
  version: 1,
  scope: "conversation",
  history: "rewindable",
  fork: "asOf",
  initial: () => ({ steps: [] as Array<{ text: string; status: string }> }),
})

export const CodemodeStoreDoc = defineDoc({
  checkpointWhen: () => false,
  kind: "sumire.codemode-store",
  version: 1,
  scope: "conversation",
  history: "rewindable",
  fork: "asOf",
  initial: () => ({ values: {} as Record<string, JsonValue> }),
})

export type ResponseDelivery = {
  sourceMessageId: number
  statusMessageId?: number
  // Telegram-authenticated human only. Older deliveries have no group steering rights.
  groupSender?: { userId: number; topicId: number | null }
  mode: "default" | "publish"
}

export type SceneActor = { userId: number; topicId: number | null; attachmentThreadId?: number }
export type SceneAdmission = SceneActor & {
  selection:
    | { kind: "reply"; checkpoint?: string; messageId?: number }
    | { kind: "private" }
    | { kind: "none" }
}

export const SceneBindingDoc = defineDocFamily({
  checkpointWhen: () => false,
  kind: "sumire.three-scene-answer",
  version: 1,
  family: true,
  scope: "session",
  initial: (sceneId: string | null) => ({ sceneId }),
})

type ProjectBinding = { projectId?: string; retryReference?: string; canvasId?: string }

export const ProjectBindingDoc = defineDocFamily({
  checkpointWhen: () => false,
  kind: "sumire.three-project-answer",
  version: 1,
  family: true,
  scope: "session",
  initial: (binding: ProjectBinding) => binding,
})

export const SceneConversationDoc = defineDocFamily({
  checkpointWhen: () => false,
  kind: "sumire.three-scenes",
  version: 1,
  family: true,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: (_seed: null) => ({ sceneIds: [] as string[] }),
})

export type PendingResponse = {
  requestId: string
  conversationId: ConversationId
  content: JsonValue
  delivery: ResponseDelivery
  answerEntryId?: EntryId
  sceneAdmission?: SceneAdmission
  projectAdmission?: ProjectAdmission
  projectRetryReference?: string
  projectBuildFailed?: true
  checkpointTasks?: string[]
  projectRollback?: true
  projectCheckpoint?: { projectId: string; revision: number; path: string }
  projectPublication?: {
    key: string
    canvasId: string
    ownerId?: number
    stage: "checkpoint" | "final"
    base?: { projectId: string; revision: number }
    path?: string
  }
  projectPreview?: ProjectPreviewReceipt
  sceneIds?: string[]
  // A reply binding is distinct from a canvas opened by this request.
  replyCanvasId?: string
  canvasId?: string
  canvasLease?: { id: string; mode: "build" | "edit" }
  openingCanvas?: true
  media?: GeneratedMedia[]
  textMessageIds?: number[]
  relatedRequestIds?: string[]
  steerAfter?: SubmissionId
  waitForTurn?: true
}

// Steers are committed with their native input. A missing submission is never
// an instruction to replay a steer against a different run.
export function canAdmitSavedInput(item: PendingResponse): boolean {
  return item.answerEntryId === undefined && item.steerAfter === undefined
}

export const sceneTopicKey = (topicId: number | null) => String(topicId ?? 0)

export function sceneStatusKey(actor: SceneActor, messageId: number) {
  return `status:${actor.userId}:${sceneTopicKey(actor.topicId)}:${messageId}`
}

export async function replySceneId(tx: Tx, admission: SceneAdmission) {
  const { selection } = admission
  if (selection.kind !== "reply") return undefined
  const key =
    selection.checkpoint ??
    (selection.messageId !== undefined ? sceneStatusKey(admission, selection.messageId) : undefined)
  if (!key) return undefined
  return (await tx.doc(SceneBindingDoc, key, null)).sceneId ?? undefined
}

async function sceneReferences(tx: Tx, pending: PendingResponse, admission: SceneAdmission) {
  if (pending.openingCanvas) return []
  if (pending.sceneIds?.length) return pending.sceneIds
  if (pending.replyCanvasId) return [pending.replyCanvasId]
  const inherited = await replySceneId(tx, admission)
  return inherited ? [inherited] : []
}

export function projectBindingKey(actor: ProjectAdmission, reference: string | number) {
  const key = typeof reference === "number" ? `status:${reference}` : reference
  return `${actor.userId}:${actor.topicId ?? 0}:${key}`
}

// Session-scoped (one Telegram chat). Only live canvases have topic-wide bindings.
export function canvasBindingKey(actor: ProjectAdmission, reference: string | number) {
  const key = typeof reference === "number" ? `status:${reference}` : reference
  return `canvas:${actor.topicId ?? 0}:${key}`
}

export function projectRetryKey(pending: PendingResponse) {
  return pending.projectRetryReference ?? `retry:${pending.requestId}`
}

export async function activeProjectRetry(tx: Tx, actor: ProjectAdmission, reference: string) {
  const binding = await tx.doc(ProjectBindingDoc, projectBindingKey(actor, reference), {})
  if (!binding.projectId && binding.retryReference === reference) return binding
}

async function captureProjectBinding(tx: Tx, pending: PendingResponse, reference: string | number) {
  const admission = pending.projectAdmission
  if (!admission) return
  const key = projectBindingKey(admission, reference)
  const projectId =
    pending.projectPreview?.projectId ?? pending.projectCheckpoint?.projectId ?? admission.projectId
  const canvasId = pending.canvasId ?? pending.replyCanvasId
  if (admission.liveCanvas && canvasId) {
    // Never let a conflicting opening, a preview or an uncertain send become a shared link.
    if (
      !pending.openingCanvas &&
      (!pending.replyCanvasId || pending.replyCanvasId === canvasId) &&
      (!pending.projectPreview || "published" in pending.projectPreview)
    )
      await tx.doc(ProjectBindingDoc, canvasBindingKey(admission, reference), {
        canvasId,
        ...(projectId ? { projectId } : {}),
      })
    return
  }
  if (projectId) await tx.doc(ProjectBindingDoc, key, { projectId })
  else if (pending.projectBuildFailed) {
    // Status, replacement and later failures share one retry even across restarts.
    const retryReference = projectRetryKey(pending)
    if (!pending.projectRetryReference)
      await tx.doc(ProjectBindingDoc, projectBindingKey(admission, retryReference), {
        retryReference,
        ...(pending.canvasId ? { canvasId: pending.canvasId } : {}),
      })
    await tx.doc(ProjectBindingDoc, key, { retryReference })
  }
}

// Keep references, never a synthetic answer checkpoint or a request to replay.
export async function captureInterruptedBindings(
  tx: Tx,
  pending: PendingResponse,
  delivered: readonly number[] = [],
) {
  if (pending.answerEntryId !== undefined) return
  const status = pending.delivery.statusMessageId
  if (
    pending.projectBuildFailed ||
    pending.projectCheckpoint ||
    pending.canvasId ||
    pending.replyCanvasId
  ) {
    for (const id of delivered)
      if (id !== status && Number.isSafeInteger(id) && id > 0)
        await captureProjectBinding(tx, pending, id)
  }
  if (status === undefined) return
  await captureProjectBinding(tx, pending, status)
  const admission = pending.sceneAdmission
  if (!admission) return
  const ids = await sceneReferences(tx, pending, admission)
  if (ids.length === 1 && ids[0])
    (await tx.doc(SceneBindingDoc, sceneStatusKey(admission, status), null)).sceneId = ids[0]
}

export async function captureAnswerBindings(tx: Tx, pending: PendingResponse, entryId: EntryId) {
  const key = `${pending.conversationId}:${entryId}`
  await captureProjectBinding(tx, pending, key)
  const admission = pending.sceneAdmission
  if (!admission) return
  const ids = await sceneReferences(tx, pending, admission)
  if (!ids.length) return
  if (ids.length === 1 && ids[0]) {
    const scene = await tx.doc(SceneBindingDoc, key, null)
    scene.sceneId = ids[0]
  }
  const conversation = await tx.doc(
    SceneConversationDoc,
    pending.conversationId,
    sceneTopicKey(admission.topicId),
    null,
  )
  conversation.sceneIds = [...new Set([...conversation.sceneIds, ...ids])].slice(0, 2)
}

export const OutboxDoc = defineDoc({
  checkpointWhen: () => false,
  kind: "sumire.outbox",
  version: 1,
  scope: "session",
  initial: () => ({
    pending: [] as PendingResponse[],
    mediaReceipts: [] as Array<{ requestId: string; id: string; messageId: number }>,
  }),
})
