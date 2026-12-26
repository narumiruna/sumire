import type { FileHandle } from "node:fs/promises"
import { artifactType } from "./artifacts.js"
import { canvasPolicy } from "./project-policy.js"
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
      csp: canvasPolicy("http://127.0.0.1:*/v/1/", "'none'"),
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

export async function readSizedFile(file: FileHandle, size: number, signal: AbortSignal) {
  const bytes = Buffer.alloc(size)
  for (let offset = 0; offset < size; ) {
    signal.throwIfAborted()
    const { bytesRead } = await file.read(
      bytes,
      offset,
      Math.min(256 * 1024, size - offset),
      offset,
    )
    if (!bytesRead) throw new Error("Incomplete Three.js worker file")
    offset += bytesRead
  }
  return bytes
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
  // The ephemeral build index records lengths so the host can read each
  // output directly into a bounded buffer, without a second full-size copy.
  const raw = await read("files.json", limits.files * (maxPath + 24) + 2)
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
  for (const entry of manifest) {
    if (!Array.isArray(entry) || entry.length !== 2) throw new ThreeProjectWorkerError("build")
    const [path, size] = entry
    if (typeof path !== "string" || !artifactType(path) || !Number.isSafeInteger(size) || size < 0)
      throw new ThreeProjectWorkerError("build")
    if (size > remaining) throw new ThreeProjectWorkerError("limit")
    const bytes = await read(`result/${path}`, size)
    if (bytes.length !== size) throw new ThreeProjectWorkerError("build")
    remaining -= size
    files.push({ path, bytes })
  }
  return files
}
