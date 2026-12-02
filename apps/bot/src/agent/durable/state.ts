import { randomUUID } from "node:crypto"

import type { JsonValue } from "@earendil-works/chord/json"
import {
  type ConversationId,
  defineDoc,
  defineDocFamily,
  type EntryId,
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
  mode: "default" | "publish"
}

export type SceneActor = { userId: number; topicId: number | null }
export type SceneAdmission = SceneActor & {
  selection: { kind: "reply"; checkpoint: string } | { kind: "private" } | { kind: "none" }
}

export const SceneAnswerDoc = defineDocFamily({
  checkpointWhen: () => false,
  kind: "sumire.three-scene-answer",
  version: 1,
  family: true,
  scope: "session",
  initial: (sceneId: string | null) => ({ sceneId }),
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
  projectPreview?: ProjectPreviewReceipt
  sceneIds?: string[]
  media?: GeneratedMedia[]
  textMessageIds?: number[]
  relatedRequestIds?: string[]
}

export const sceneTopicKey = (topicId: number | null) => String(topicId ?? 0)

export async function captureSceneAnswer(tx: Tx, pending: PendingResponse, entryId: EntryId) {
  const admission = pending.sceneAdmission
  const ids = pending.sceneIds
  if (!admission || !ids?.length) return
  if (ids.length === 1 && ids[0]) {
    const scene = await tx.doc(SceneAnswerDoc, `${pending.conversationId}:${entryId}`, null)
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
