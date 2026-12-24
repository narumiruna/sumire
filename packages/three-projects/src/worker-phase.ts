import { artifactType } from "./artifacts.js"
import { contentSecurityPolicy } from "./display.js"
import { threeProjectLimits as limits, type ProjectFile } from "./types.js"
import { ThreeProjectWorkerError } from "./worker-progress.js"

export type WorkerRole = "build" | "render"
export const maxPath = 240
export const segment = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/u

export function workerArgs(role: WorkerRole, files: ProjectFile[]) {
  if (role === "build") return [String(limits.files), String(limits.artifactBytes), String(maxPath)]
  return [
    JSON.stringify({
      files: files.map(({ path }) => [path, artifactType(path)]),
      views: { desktop: limits.desktop, mobile: limits.mobile },
      maxBytes: limits.previewBytes,
      csp: contentSecurityPolicy,
    }),
  ]
}

export function checkExit(role: WorkerRole, code: number | null) {
  if (code === 0) return
  if (code === 11) throw new ThreeProjectWorkerError("limit")
  if (code === 12) throw new ThreeProjectWorkerError("asset")
  if (code === 13) throw new ThreeProjectWorkerError("network")
  if (code === 14) throw new ThreeProjectWorkerError("timeout")
  if (code === 10) throw new ThreeProjectWorkerError(role === "build" ? "build" : "preview")
  throw new ThreeProjectWorkerError("unavailable")
}

export async function readResults(
  role: WorkerRole,
  read: (path: string, limit: number) => Promise<Buffer>,
): Promise<ProjectFile[]> {
  if (role === "render") {
    const version = await read("result/browser-version", 32)
    const desktop = await read("result/desktop.png", limits.previewBytes)
    const mobile = await read("result/mobile.png", limits.previewBytes - desktop.length)
    return [
      { path: "browser-version", bytes: version },
      { path: "desktop.png", bytes: desktop },
      { path: "mobile.png", bytes: mobile },
    ]
  }
  const raw = await read("files.json", limits.files * (maxPath + 3) + 2)
  let manifest: unknown
  try {
    manifest = JSON.parse(raw.toString("utf8"))
  } catch {
    throw new ThreeProjectWorkerError("build")
  }
  if (!Array.isArray(manifest)) throw new ThreeProjectWorkerError("build")
  if (manifest.length > limits.files) throw new ThreeProjectWorkerError("limit")
  const files: ProjectFile[] = []
  let remaining = limits.artifactBytes
  for (const name of manifest) {
    if (typeof name !== "string" || !artifactType(name)) throw new ThreeProjectWorkerError("build")
    const bytes = await read(`result/${name}`, remaining)
    remaining -= bytes.length
    files.push({ path: name, bytes })
  }
  return files
}
