export const threeProjectToolName = "threejs_build_project"
export const openCanvasToolName = "threejs_open_canvas"
export const unpublishSceneToolName = "threejs_unpublish_scene"
export const liveCanvasToolNames = [
  openCanvasToolName,
  threeProjectToolName,
  unpublishSceneToolName,
] as const
export const threeProjectPublicPath = "/var/lib/sumire-three-projects"

type ProjectActor = {
  userId: number
  topicId?: number
}

export type ProjectOwner = ProjectActor & { chatId: number }

export function validProjectOwner({ userId, chatId, topicId }: ProjectOwner): boolean {
  return (
    Number.isSafeInteger(userId) &&
    userId > 0 &&
    Number.isSafeInteger(chatId) &&
    (chatId === userId || chatId < 0) &&
    (topicId === undefined || (chatId < 0 && Number.isSafeInteger(topicId) && topicId > 0))
  )
}

export type ProjectAdmission = ProjectActor & {
  // Absent from requests admitted under the old preview-only contract.
  liveCanvas?: true
  replyToBotMessageId?: number
  checkpoint?: string
  projectId?: string
}

// Keep the existing outbox field so old previews retain their original delivery contract.
export type ProjectPreviewReceipt = ProjectActor & { projectId: string } & (
    | { id: string }
    | { published: { canvasId: string; revision: number } }
  )

export interface ProjectTarget {
  projectId: string
  revision: number
}
