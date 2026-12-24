import { createHash, randomBytes } from "node:crypto"
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { open } from "node:fs/promises"
import { dirname, extname, join } from "node:path"
import { type ProjectFile, threeProjectLimits } from "./types.js"

const segment = /^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,127}$/u
const digestPattern = /^[a-f0-9]{64}$/u
const manifestLimit = threeProjectLimits.files * 360 + 128
const mediaTypes: ReadonlyMap<string, string> = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json"],
  [".bin", "application/octet-stream"],
  [".glb", "model/gltf-binary"],
  [".gltf", "model/gltf+json"],
  [".png", "image/png"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".webp", "image/webp"],
  [".avif", "image/avif"],
  [".gif", "image/gif"],
  [".svg", "image/svg+xml"],
  [".ktx2", "image/ktx2"],
  [".hdr", "image/vnd.radiance"],
  [".exr", "image/x-exr"],
  [".dds", "image/vnd-ms.dds"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
])

export type ManifestEntry = { path: string; size: number; sha256: string }
export type PublicState = { revision: number; manifest: string | null }

export function artifactType(path: string): string | undefined {
  if (path.length > 240 || !path.split("/").every((part) => segment.test(part))) return
  const extension = extname(path).toLowerCase()
  if (extension === ".html" && path !== "index.html") return
  return mediaTypes.get(extension)
}

export function digest(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex")
}

function validateManifest(value: unknown): ManifestEntry[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > threeProjectLimits.files)
    throw new Error("Invalid Three.js artifact file count")
  const entries: ManifestEntry[] = []
  const files = new Set<string>()
  const dirs = new Map<string, string>()
  let total = 0
  for (const entry of value) {
    if (
      !entry ||
      typeof entry.path !== "string" ||
      !artifactType(entry.path) ||
      !Number.isSafeInteger(entry.size) ||
      entry.size < 0 ||
      typeof entry.sha256 !== "string" ||
      !digestPattern.test(entry.sha256)
    ) {
      throw new Error("Invalid Three.js artifact entry")
    }
    total += entry.size
    if (total > threeProjectLimits.artifactBytes) throw new Error("Three.js artifact is too large")
    const key = entry.path.toLowerCase()
    if (files.has(key) || dirs.has(key)) throw new Error("Conflicting Three.js artifact paths")
    files.add(key)
    for (let dir = dirname(entry.path); dir !== "."; dir = dirname(dir)) {
      const key = dir.toLowerCase()
      if (files.has(key) || (dirs.has(key) && dirs.get(key) !== dir))
        throw new Error("Conflicting Three.js artifact paths")
      dirs.set(key, dir)
    }
    entries.push({ path: entry.path, size: entry.size, sha256: entry.sha256 })
  }
  if (!entries.some(({ path, size }) => path === "index.html" && size > 0))
    throw new Error("Three.js artifact must contain index.html")
  return entries
}

export function makeManifest(files: ProjectFile[]): Buffer {
  if (!Array.isArray(files) || files.length > threeProjectLimits.files)
    throw new Error("Invalid Three.js artifact file count")
  let size = 0
  const entries: ManifestEntry[] = []
  for (const file of files) {
    if (!Buffer.isBuffer(file?.bytes)) throw new Error("Invalid Three.js artifact file")
    size += file.bytes.length
    if (size > threeProjectLimits.artifactBytes) throw new Error("Three.js artifact is too large")
    entries.push({ path: file.path, size: file.bytes.length, sha256: digest(file.bytes) })
  }
  return Buffer.from(JSON.stringify(validateManifest(entries)))
}

export function syncDirectory(dir: string): void {
  const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export function ensureDirectory(dir: string, mode = 0o755): void {
  const firstCreated = mkdirSync(dir, { recursive: true, mode })
  if (firstCreated) {
    for (let parent = dirname(dir), end = dirname(firstCreated); ; parent = dirname(parent)) {
      syncDirectory(parent)
      if (parent === end || parent === dirname(parent)) break
    }
  }
  assertDirectory(dir)
}

export function assertDirectory(dir: string): void {
  if (!lstatSync(dir).isDirectory()) throw new Error("Invalid Three.js artifact directory")
}

export function readBounded(path: string, max: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > max) throw new Error("Invalid Three.js stored file")
    const bytes = Buffer.alloc(stat.size)
    for (let offset = 0; offset < bytes.length; ) {
      const size = readSync(fd, bytes, offset, bytes.length - offset, null)
      if (!size) throw new Error("Incomplete Three.js stored file")
      offset += size
    }
    if (readSync(fd, Buffer.alloc(1), 0, 1, null)) throw new Error("Oversize Three.js stored file")
    return bytes
  } finally {
    closeSync(fd)
  }
}

export function readVerified(path: string, max: number, sha256: string): Buffer {
  const bytes = readBounded(path, max)
  if (digest(bytes) !== sha256)
    throw new Error("Three.js stored file failed integrity verification")
  return bytes
}

export function readManifest(dir: string, sha256: string): ManifestEntry[] {
  assertDirectory(dir)
  const bytes = readVerified(join(dir, "manifest.json"), manifestLimit, sha256)
  return validateManifest(JSON.parse(bytes.toString("utf8")))
}

function artifactPath(dir: string, entry: ManifestEntry) {
  if (!artifactType(entry.path)) throw new Error("Invalid Three.js artifact path")
  const path = join(dir, "files", entry.path)
  for (let parent = dirname(path); parent !== dir; parent = dirname(parent)) assertDirectory(parent)
  return path
}

// Large assets share the bot event loop with Telegram. Verify in bounded chunks before sending.
export async function readDisplayFile(dir: string, entry: ManifestEntry, signal: AbortSignal) {
  const file = await open(
    artifactPath(dir, entry),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size !== entry.size) throw new Error("Invalid Three.js stored file")
    signal.throwIfAborted()
    const bytes = Buffer.alloc(entry.size)
    const hash = createHash("sha256")
    for (let offset = 0; offset < bytes.length; ) {
      signal.throwIfAborted()
      const { bytesRead } = await file.read(
        bytes,
        offset,
        Math.min(256 * 1024, bytes.length - offset),
        null,
      )
      if (!bytesRead) throw new Error("Incomplete Three.js stored file")
      hash.update(bytes.subarray(offset, offset + bytesRead))
      offset += bytesRead
    }
    if ((await file.read(Buffer.alloc(1))).bytesRead || hash.digest("hex") !== entry.sha256)
      throw new Error("Three.js stored file failed integrity verification")
    return bytes
  } finally {
    await file.close()
  }
}

export function readArtifactFile(dir: string, entry: ManifestEntry): Buffer {
  const bytes = readVerified(artifactPath(dir, entry), entry.size, entry.sha256)
  if (bytes.length !== entry.size)
    throw new Error("Three.js stored file size did not match manifest")
  return bytes
}

export function readArtifact(dir: string, sha256: string): ProjectFile[] {
  return readManifest(dir, sha256).map((entry) => ({
    path: entry.path,
    bytes: readArtifactFile(dir, entry),
  }))
}

export function writeArtifact(dir: string, manifest: Buffer, files: ProjectFile[]): void {
  mkdirSync(dir)
  const parents = new Set([dir])
  for (const file of files) {
    const path = join(dir, "files", file.path)
    const parent = dirname(path)
    mkdirSync(parent, { recursive: true })
    writeFileSync(path, file.bytes, { flag: "wx", flush: true })
    for (let part = parent; part !== dir; part = dirname(part)) parents.add(part)
  }
  writeFileSync(join(dir, "manifest.json"), manifest, { flag: "wx", flush: true })
  for (const parent of parents) syncDirectory(parent)
  syncDirectory(dirname(dir))
}

export function parseState(value: string): PublicState {
  const state = JSON.parse(value)
  if (
    !state ||
    !Number.isSafeInteger(state.revision) ||
    state.revision < 1 ||
    (state.manifest !== null &&
      (typeof state.manifest !== "string" || !digestPattern.test(state.manifest))) ||
    value !== JSON.stringify({ revision: state.revision, manifest: state.manifest })
  ) {
    throw new Error("Invalid Three.js public state")
  }
  return { revision: state.revision, manifest: state.manifest }
}

export function readState(projectDir: string): string | null {
  try {
    assertDirectory(projectDir)
    const text = readBounded(join(projectDir, "state.json"), 128).toString("utf8")
    parseState(text)
    return text
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
    throw error
  }
}

export function writeState(projectDir: string, text: string): void {
  const temporary = join(projectDir, `.state-${randomBytes(16).toString("hex")}`)
  try {
    writeFileSync(temporary, text, { flag: "wx", flush: true })
    renameSync(temporary, join(projectDir, "state.json"))
    syncDirectory(projectDir)
  } finally {
    rmSync(temporary, { force: true })
  }
}
