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

function decodeHeader(header: string, role: WorkerRole, limit: number) {
  const invalid = new ThreeProjectWorkerError("unavailable")
  let value: unknown
  try {
    value = JSON.parse(header)
  } catch {
    throw invalid
  }
  if (!Array.isArray(value) || value.length !== 2) throw invalid
  const [code, entries] = value
  checkExit(role, code)
  if (!Array.isArray(entries) || entries.length > limits.files) throw invalid
  let size = 0
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2) throw invalid
    const [path, length] = entry
    if (
      typeof path !== "string" ||
      path.length > maxPath ||
      !path.split("/").every((part) => segment.test(part)) ||
      !Number.isSafeInteger(length) ||
      length < 0
    )
      throw invalid
    size += length
    if (size > limit) throw new ThreeProjectWorkerError("limit")
  }
  // Allocate only after checking the complete header. Fill one backing buffer
  // directly from the socket instead of retaining chunks and concatenating.
  const payload = Buffer.alloc(size)
  let offset = 0
  const files = entries.map(([path, length]) => {
    const bytes = payload.subarray(offset, offset + length)
    offset += length
    return { path, bytes }
  })
  return { files, payload }
}

export async function receiveFiles(
  stream: AsyncIterable<Buffer>,
  role: WorkerRole,
  limit: number,
  progress?: Writable,
): Promise<ProjectFile[]> {
  const header = Buffer.alloc(maxHeader)
  let progressBytes = 0
  let started = false
  let offset = 0
  let packet: ReturnType<typeof decodeHeader> | undefined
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
    if (!packet) {
      const end = chunk.indexOf(10)
      const length = end < 0 ? chunk.length : end
      if (offset + length >= maxHeader) throw new ThreeProjectWorkerError("limit")
      offset += chunk.copy(header, offset, 0, length)
      if (end < 0) continue
      packet = decodeHeader(header.toString("utf8", 0, offset), role, limit)
      offset = 0
      chunk = chunk.subarray(end + 1)
    }
    if (offset + chunk.length > packet.payload.length)
      throw new ThreeProjectWorkerError("unavailable")
    offset += chunk.copy(packet.payload, offset)
  }
  if (!packet || offset !== packet.payload.length) throw new ThreeProjectWorkerError("unavailable")
  return packet.files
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
