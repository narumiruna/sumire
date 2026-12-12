export const threeProjectToolName = "build_three_project"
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
  replyToBotMessageId?: number
  checkpoint?: string
  projectId?: string
}

export type ProjectPreviewReceipt = ProjectActor & {
  id: string
  projectId: string
}

export interface ProjectTarget {
  projectId: string
  revision: number
}
