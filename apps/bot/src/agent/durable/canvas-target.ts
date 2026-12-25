import { threeSceneIdSchema } from "@narumitw/sumire-contracts/three-scenes"
import type { SceneStore } from "../../scenes/store.js"
import type { ThreeProjectStore } from "../../three-projects/store.js"
import { type ProjectOwner, validProjectOwner } from "../../three-projects/types.js"
import type { PendingResponse } from "./state.js"

export function canvasActor(pending: PendingResponse, chatId: number): ProjectOwner | undefined {
  const actor = pending.sceneAdmission
  const project = pending.projectAdmission
  const { groupSender, mode, sourceMessageId } = pending.delivery
  if (
    !actor ||
    !project ||
    actor.userId !== project.userId ||
    actor.topicId !== (project.topicId ?? null) ||
    mode !== "default" ||
    !Number.isSafeInteger(sourceMessageId) ||
    sourceMessageId <= 0 ||
    (groupSender &&
      (chatId >= 0 || groupSender.userId !== actor.userId || groupSender.topicId !== actor.topicId))
  )
    return
  const owner = { chatId, userId: actor.userId, topicId: project.topicId }
  if (validProjectOwner(owner)) return owner
}

/** Resolve only host-recorded selections. A path, URL or conversation alone is not a binding. */
export function resolveCanvas(
  pending: PendingResponse,
  chatId: number,
  store: ThreeProjectStore,
  scenes: SceneStore,
): { id: string; owner: ProjectOwner } | undefined {
  const project = pending.projectAdmission
  if (!project?.liveCanvas || pending.openingCanvas) return
  const actor = canvasActor(pending, chatId)
  if (!actor) return
  const messageId = project.replyToBotMessageId
  const selection = pending.sceneAdmission?.selection
  if (
    messageId !== undefined &&
    selection?.kind === "reply" &&
    ((selection.messageId !== undefined && selection.messageId !== messageId) ||
      (selection.checkpoint && project.checkpoint && selection.checkpoint !== project.checkpoint))
  )
    return
  let linked: string | undefined
  let notice: ReturnType<ThreeProjectStore["publishedCanvasForReply"]>
  if (messageId !== undefined) {
    if (!Number.isSafeInteger(messageId) || messageId <= 0) return
    const direct = scenes.canvasForReply({ ...actor, topicId: actor.topicId ?? null }, messageId)
    notice = store.publishedCanvasForReply(actor, messageId)
    linked = direct ?? notice?.canvasId ?? pending.replyCanvasId
    if (!linked && project.projectId) linked = store.canvasForProject(actor, project.projectId)
    if (
      (notice && notice.canvasId !== linked) ||
      (pending.replyCanvasId && pending.replyCanvasId !== linked)
    )
      return
  } else if (pending.replyCanvasId || project.projectId) return

  const id = pending.canvasId ?? linked
  if (!id || (linked && linked !== id) || !threeSceneIdSchema.safeParse(id).success) return
  const creator = scenes.publicCanvas(id)?.owner
  if (!creator || creator.chatId !== chatId || creator.topicId !== (actor.topicId ?? null)) return
  if (creator.userId !== actor.userId && !(chatId < 0 && linked && pending.delivery.groupSender))
    return
  const owner = { ...creator, topicId: creator.topicId ?? undefined }
  if (!validProjectOwner(owner)) return
  const receipt = scenes.canvasDelivery(creator, id)
  if (typeof receipt !== "number" || !Number.isSafeInteger(receipt) || receipt <= 0) return

  // A blank delivered canvas has no project yet. Never treat a failed lookup for a
  // specific project as permission to create a different one on that canvas.
  const target = store.targetForCanvas(owner, id)
  const preview = pending.projectPreview
  const operation = pending.projectPublication
  if (
    (operation &&
      (operation.canvasId !== id ||
        (operation.ownerId ?? actor.userId) !== owner.userId ||
        (operation.base && operation.base.projectId !== target?.projectId))) ||
    (project.projectId && project.projectId !== target?.projectId) ||
    (notice && notice.projectId !== target?.projectId) ||
    (pending.projectCheckpoint && pending.projectCheckpoint.projectId !== target?.projectId) ||
    (preview &&
      (!("published" in preview) ||
        preview.published.canvasId !== id ||
        (preview.published.ownerId ?? preview.userId) !== owner.userId ||
        preview.userId !== actor.userId ||
        preview.topicId !== actor.topicId ||
        preview.projectId !== target?.projectId)) ||
    (target &&
      target.revision > 0 &&
      store.activeCanvasRelease(creator, id)?.projectId !== target.projectId)
  )
    return
  return { id, owner }
}

/** Pin no-build replies as well as edits, before the first model or coding call. */
export function admitCanvas(
  pending: PendingResponse,
  chatId: number,
  store: ThreeProjectStore,
  scenes: SceneStore,
): void {
  const project = pending.projectAdmission
  if (!project?.liveCanvas || project.replyToBotMessageId === undefined) return
  const canvas = resolveCanvas(pending, chatId, store, scenes)
  if (!canvas) {
    // Never turn a conflicting or stale link into an unbound request or
    // silently fall back to a different Telegram receipt on the next call.
    if (pending.replyCanvasId) {
      delete pending.projectAdmission
      delete pending.replyCanvasId
    }
    return
  }
  pending.replyCanvasId = canvas.id
  const target = store.targetForCanvas(canvas.owner, canvas.id)
  if (target) project.projectId = target.projectId
}
