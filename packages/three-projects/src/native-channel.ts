import { type IncomingMessage, request } from "node:http"
import type { Writable } from "node:stream"
import { threeProjectLimits as limits, type ProjectFile } from "./types.js"
import { checkExit, maxPath, segment, type WorkerRole } from "./worker-phase.js"
import { ThreeProjectWorkerError } from "./worker-progress.js"

export const workerSocket = "/run/sumire-three/worker.sock"
const maxHeader = limits.files * (maxPath + 24)
const maxProgress = 4096

// Each half of the exchange has optional ASCII progress lines, a NUL, a single
// bounded JSON header, then the exact bytes in manifest order. No filesystem is shared.
export function sendFiles(stream: Writable, code: number, files: ProjectFile[]) {
  const header = JSON.stringify([code, files.map(({ path, bytes }) => [path, bytes.length])])
  stream.write(`\0${header}\n`)
  for (const { bytes } of files) stream.write(bytes)
  stream.end()
}

export async function receiveFiles(
  stream: AsyncIterable<Buffer>,
  role: WorkerRole,
  limit: number,
  progress?: Writable,
): Promise<ProjectFile[]> {
  const chunks: Buffer[] = []
  let progressBytes = 0
  let size = 0
  let started = false
  for await (let chunk of stream) {
    if (!started) {
      const split = chunk.indexOf(0)
      const markers = split < 0 ? chunk : chunk.subarray(0, split)
      progressBytes += markers.length
      if (progressBytes > maxProgress || (!progress && progressBytes))
        throw new ThreeProjectWorkerError("unavailable")
      if (markers.length) progress?.write(markers)
      if (split < 0) continue
      started = true
      chunk = chunk.subarray(split + 1)
    }
    size += chunk.length
    if (size > maxHeader + limit) throw new ThreeProjectWorkerError("limit")
    chunks.push(chunk)
  }
  const packet = Buffer.concat(chunks, size)
  const end = packet.indexOf(10)
  const invalid = new ThreeProjectWorkerError("unavailable")
  if (end < 0 || end >= maxHeader) throw invalid
  let header: unknown
  try {
    header = JSON.parse(packet.toString("utf8", 0, end))
  } catch {
    throw invalid
  }
  if (!Array.isArray(header) || header.length !== 2) throw invalid
  const [code, entries] = header
  checkExit(role, code)
  if (!Array.isArray(entries) || entries.length > limits.files) throw invalid
  let offset = end + 1
  if (size - offset > limit) throw new ThreeProjectWorkerError("limit")
  const files: ProjectFile[] = []
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2) throw invalid
    const [path, length] = entry
    if (
      typeof path !== "string" ||
      path.length > maxPath ||
      !path.split("/").every((part) => segment.test(part)) ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      length > size - offset
    )
      throw invalid
    files.push({ path, bytes: packet.subarray(offset, offset + length) })
    offset += length
  }
  if (offset !== size) throw invalid
  return files
}

export async function runNative(
  role: WorkerRole,
  files: ProjectFile[],
  signal: AbortSignal,
  stdout?: Writable,
): Promise<ProjectFile[]> {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(
      { socketPath: workerSocket, path: `/${role}`, method: "POST", agent: false, signal },
      resolve,
    )
    req.on("error", reject)
    sendFiles(req, 0, files)
  })
  if (response.statusCode !== 200) {
    response.destroy()
    if (response.statusCode === 409) throw ThreeProjectWorkerError.busy()
    throw new ThreeProjectWorkerError("unavailable")
  }
  return receiveFiles(
    response,
    role,
    role === "build" ? limits.artifactBytes : limits.previewBytes + 32,
    stdout,
  )
}
