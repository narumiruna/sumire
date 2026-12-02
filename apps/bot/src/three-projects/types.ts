export const threeProjectToolName = "build_three_project"
export const threeProjectPublicPath = "/var/lib/sumire-three-projects"

export interface ProjectOwner {
  userId: number
  chatId: number
}

export type ProjectAdmission = {
  userId: number
  replyToBotMessageId?: number
}

export type ProjectPreviewReceipt = {
  id: string
  userId: number
}

export interface ProjectTarget {
  projectId: string
  revision: number
}
