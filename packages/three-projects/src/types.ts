// Keep existing 24 MiB artifacts readable. The upper bound fits both trees
// and leaves 256 MiB of scratch space on the native worker's tmpfs.
function projectBudgetMiB(value = "128"): number {
  const mib = Number(value)
  if (!/^[1-9][0-9]{1,2}$/u.test(value) || mib < 24 || mib > 512)
    throw new Error("THREE_PROJECT_MAX_MIB must be an integer from 24 to 512")
  return mib
}

const projectBytes = projectBudgetMiB(process.env.THREE_PROJECT_MAX_MIB) * 1024 * 1024

export const threeProjectLimits = {
  sourceBytes: projectBytes,
  artifactBytes: projectBytes,
  previewBytes: 4 * 1024 * 1024,
  // The renderer receives all paths and MIME types in one Linux argv string.
  files: 384,
  desktop: { width: 640, height: 420 },
  mobile: { width: 320, height: 480 },
  buildMs: 60_000,
  previewMs: 270_000,
} as const

export const threeProjectIdPattern = /^[a-f0-9]{32}$/u

export interface ProjectFile {
  path: string
  bytes: Buffer
}

export interface ProjectPreviewImages {
  desktop: Buffer
  mobile: Buffer
  browserVersion: string
}

export type ProjectSource = {
  projectPath: string
  files: { path: string; content: string }[]
}

export interface ProjectArtifact extends ProjectPreviewImages {
  source?: ProjectSource
  files: ProjectFile[]
}
