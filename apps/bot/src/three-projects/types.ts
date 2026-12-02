export const threeProjectLimits = {
  sourceBytes: 16 * 1024 * 1024,
  artifactBytes: 24 * 1024 * 1024,
  previewBytes: 4 * 1024 * 1024,
  files: 128,
  desktop: { width: 640, height: 420 },
  mobile: { width: 320, height: 480 },
  buildMs: 60_000,
  previewMs: 270_000,
} as const

export const threeProjectToolName = "build_three_project"
export const threeProjectPublicPath = "/var/lib/sumire-three-projects"

export const threeProjectIdPattern = /^[a-f0-9]{32}$/u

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

export interface ProjectFile {
  path: string
  bytes: Buffer
}

export interface ProjectPreviewImages {
  desktop: Buffer
  mobile: Buffer
  browserVersion: string
}

export interface ProjectArtifact extends ProjectPreviewImages {
  files: ProjectFile[]
}
