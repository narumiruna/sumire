import { LiveDoc, type ToolExecutionApi, type Tx } from "@earendil-works/pi-durable"
import { OutboxDoc } from "./state.js"

export async function livePendingRequest(tx: Tx, api: ToolExecutionApi) {
  const live = await tx.doc(LiveDoc, api.conversationId)
  const run = live.run
  if (
    run?.inputs.length !== 1 ||
    !live.tools?.some((slot) => slot.taskId === api.taskId && slot.callId === api.callId)
  )
    return undefined
  const id = run.inputs[0]
  if (id === undefined) return undefined
  const task = await tx.task(api.taskId)
  if (task?.abortRequested || task?.state.status !== "running") return undefined
  const submission = await tx.submission(id)
  if (
    submission?.type !== "input" ||
    submission.status !== "placed" ||
    submission.conversationId !== api.conversationId ||
    !submission.requestId
  )
    return undefined
  const pending = (await tx.doc(OutboxDoc)).pending.find(
    (item) => item.requestId === submission.requestId && item.conversationId === api.conversationId,
  )
  return pending && !pending.relatedRequestIds?.length ? pending : undefined
}
