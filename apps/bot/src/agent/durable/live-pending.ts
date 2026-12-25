import {
  type ConversationId,
  LiveDoc,
  type ToolExecutionApi,
  type Tx,
} from "@earendil-works/pi-durable"
import { OutboxDoc } from "./state.js"

export async function placedRequest(tx: Tx, conversationId: ConversationId) {
  const { run } = await tx.doc(LiveDoc, conversationId)
  if (run?.inputs.length !== 1) return undefined
  const id = run.inputs[0]
  if (id === undefined) return undefined
  const submission = await tx.submission(id)
  if (
    submission?.type !== "input" ||
    submission.status !== "placed" ||
    submission.conversationId !== conversationId ||
    !submission.requestId
  )
    return undefined
  const pending = (await tx.doc(OutboxDoc)).pending.find(
    (item) => item.requestId === submission.requestId && item.conversationId === conversationId,
  )
  return pending && !pending.relatedRequestIds?.length ? pending : undefined
}

export async function livePendingRequest(tx: Tx, api: ToolExecutionApi, allowNested = false) {
  const live = await tx.doc(LiveDoc, api.conversationId)
  const matches = (slot: { taskId?: number; callId: string }) =>
    slot.taskId === api.taskId && slot.callId === api.callId
  if (!live.tools?.some(matches) && !(allowNested && live.nestedTools?.some(matches))) return
  const task = await tx.task(api.taskId)
  if (task?.abortRequested || task?.state.status !== "running") return
  return placedRequest(tx, api.conversationId)
}
