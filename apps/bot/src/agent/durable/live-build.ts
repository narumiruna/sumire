import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import type { Harness, Tx } from "@earendil-works/pi-durable"
import type { ThreeProjectStore } from "../../three-projects/store.js"
import type { ProjectTarget } from "../../three-projects/types.js"
import { activeProjectRetry, OutboxDoc, type PendingResponse } from "./state.js"

export function recordPublication(pending: PendingResponse, release: ProjectTarget) {
  const operation = pending.projectPublication
  const actor = pending.projectAdmission
  if (!operation || !actor) throw new Error("Missing live build reservation")
  const { canvasId, stage, path } = operation
  if (stage === "checkpoint") {
    if (!path) throw new Error("Missing checkpoint directory")
    pending.projectCheckpoint = { ...release, path }
  } else {
    pending.projectPreview = {
      userId: actor.userId,
      ...(actor.topicId !== undefined ? { topicId: actor.topicId } : {}),
      projectId: release.projectId,
      published: { canvasId, revision: release.revision },
    }
    delete pending.projectCheckpoint
  }
  delete pending.projectPublication
  pending.canvasId = canvasId
  if (!pending.sceneIds?.includes(canvasId))
    pending.sceneIds = [...(pending.sceneIds ?? []), canvasId].slice(0, 2)
}

export function completeProjectBinding(
  pending: PendingResponse,
  projectId: string,
  retry?: Awaited<ReturnType<typeof activeProjectRetry>>,
) {
  if (retry) {
    retry.projectId = projectId
    delete retry.retryReference
  }
  delete pending.projectBuildFailed
  delete pending.projectRetryReference
}

// The public switch and the Pi outbox live in separate databases. Recover only
// a matching, still-current receipt. Never build or switch a release on recovery.
export async function reconcilePublication(
  tx: Tx,
  pending: PendingResponse,
  store: ThreeProjectStore,
  chatId: number,
) {
  const operation = pending.projectPublication
  const actor = pending.projectAdmission
  if (!operation || !actor) return
  const { key, canvasId, stage } = operation
  const receipt = store.canvasReceipt(
    { chatId, userId: actor.userId, topicId: actor.topicId },
    key,
    canvasId,
    stage,
  )
  if (!receipt) {
    delete pending.projectPublication
    return
  }
  const retry = pending.projectRetryReference
    ? await activeProjectRetry(tx, actor, pending.projectRetryReference)
    : undefined
  recordPublication(pending, receipt)
  completeProjectBinding(pending, receipt.projectId, retry)
}

export async function recoverLiveBuilds(
  harness: Harness,
  store: ThreeProjectStore,
  chatId: number,
) {
  const outbox = await harness.snapshot(OutboxDoc, context)
  if (!outbox?.pending.some((item) => item.projectPublication)) return
  await harness.commit(async (tx) => {
    for (const pending of (await tx.doc(OutboxDoc)).pending)
      await reconcilePublication(tx, pending, store, chatId)
  }, context)
}
