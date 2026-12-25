import { createHash, randomUUID } from "node:crypto"
import type { FileHandle } from "node:fs/promises"
import { posix } from "node:path"
import {
  type Context,
  createContextKey,
  withAbortSignal,
  withContextValue,
} from "@earendil-works/chord/context"
import {
  type BinaryReader,
  err,
  FileError,
  type FileErrorCode,
  type FileInfo,
  type FileSystem,
  LineScanner,
  ok,
  type Result,
} from "@earendil-works/pi-durable/env"
import type { IFileSystem } from "just-bash"
import { Semaphore } from "../semaphore.js"
import {
  type CanvasMount,
  createFilesystem,
  createPrivateFile,
  fileStat,
  type MountSpec,
  maxFileBytes,
  openForRead,
  virtualPath,
  withCanvasMount,
  workspace,
  writableMount,
} from "./restricted-filesystem.js"

function fileError(error: unknown): FileError {
  if (error instanceof FileError) return error
  const codes: Record<string, FileErrorCode> = {
    EACCES: "permission_denied",
    EPERM: "permission_denied",
    ENOENT: "not_found",
    EISDIR: "is_directory",
    ENOTDIR: "not_directory",
    EINVAL: "invalid",
    EFBIG: "invalid",
  }
  const code = error instanceof Error && "code" in error ? String(error.code) : ""
  return new FileError(
    codes[code] ?? "unknown",
    code === "EFBIG"
      ? `File exceeds ${maxFileBytes} bytes`
      : `File operation failed: ${codes[code] ?? "unknown"}`,
  )
}

async function result<T>(
  context: Context,
  action: () => T | Promise<T>,
): Promise<Result<T, FileError>> {
  try {
    context.abortSignal?.throwIfAborted()
    return ok(await action())
  } catch (error) {
    return err(
      context.abortSignal?.aborted
        ? new FileError("aborted", "File operation aborted")
        : fileError(error),
    )
  }
}

async function unsupported(): Promise<Result<never, FileError>> {
  return err(new FileError("not_supported", "Operation unavailable in the Native workspace"))
}

function metadata(
  path: string,
  entry: { isDirectory(): boolean; size: number; mtimeMs: number },
): FileInfo {
  return {
    path,
    name: posix.basename(path),
    kind: entry.isDirectory() ? "directory" : "file",
    size: entry.size,
    mtimeMs: entry.mtimeMs,
  }
}

/** One descriptor for all probes, scans and image reads, even across a rename. */
function reader(path: string, handle: FileHandle): BinaryReader {
  async function read(offset: number, length: number, context: Context) {
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length < 0 ||
      length > maxFileBytes
    )
      throw new FileError("invalid", "Invalid byte range")
    const buffer = new Uint8Array(length)
    let total = 0
    while (total < length) {
      context.abortSignal?.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, total, length - total, offset + total)
      if (!bytesRead) break
      total += bytesRead
    }
    context.abortSignal?.throwIfAborted()
    return buffer.subarray(0, total)
  }
  return {
    info: (context) => result(context, async () => metadata(path, await handle.stat())),
    read: (offset, length, context) => result(context, () => read(offset, length, context)),
    scanLines: ({ startLine, endLine }, context) =>
      result(context, async () => {
        const scanner = new LineScanner(startLine, endLine)
        const { size } = await handle.stat()
        if (size > maxFileBytes) throw new FileError("invalid", "File too large")
        for (let position = 0; position < size; ) {
          const chunk = await read(position, Math.min(64 * 1024, size - position), context)
          if (!chunk.length) break
          scanner.push(chunk)
          position += chunk.length
        }
        return scanner.finish()
      }),
    close: () => handle.close(),
  }
}

// Durable owns one process per chat. Workers have separate JS heaps, so take the
// lease here, around the whole tool (including edit's read/modify/write).
const leases = new Map<string, { lock: Semaphore; users: number }>()

export class RestrictedFiles implements FileSystem {
  readonly #fileTool = createContextKey<{ name: string; spec: MountSpec; fs: IFileSystem }>(
    "native.fileTool",
  )
  readonly id: string
  readonly cwd = workspace
  readonly shutdown = new AbortController()
  readonly #fs

  constructor(
    readonly spec: MountSpec,
    readonly authorize: (name: string) => void,
    private readonly currentCanvas?: () => CanvasMount | undefined,
  ) {
    this.id = `native:${createHash("sha256").update(spec.workspace.root).digest("hex")}`
    this.#fs = createFilesystem(spec)
  }

  async runExclusive<T>(
    name: string,
    signal: AbortSignal | undefined,
    run: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const scoped = signal ? AbortSignal.any([signal, this.shutdown.signal]) : this.shutdown.signal
    const lease = leases.get(this.id) ?? { lock: new Semaphore(1), users: 0 }
    leases.set(this.id, lease)
    lease.users++
    let release: (() => void) | undefined
    try {
      release = await lease.lock.acquire(scoped)
      scoped.throwIfAborted()
      this.authorize(name)
      return await run(scoped)
    } finally {
      release?.()
      if (--lease.users === 0) leases.delete(this.id)
    }
  }

  protected async currentSpec() {
    const canvas = this.currentCanvas?.()
    return canvas ? withCanvasMount(this.spec, canvas) : this.spec
  }

  runFileTool<T>(name: string, context: Context, run: (scoped: Context) => Promise<T>) {
    return this.runExclusive(name, context.abortSignal, async (signal) => {
      const spec = await this.currentSpec()
      const fs = spec === this.spec ? this.#fs : createFilesystem(spec)
      return run(
        withContextValue(this.#fileTool, { name, spec, fs }, withAbortSignal(signal, context)),
      )
    })
  }

  #view(context: Context) {
    return context.value(this.#fileTool) ?? { name: undefined, spec: this.spec, fs: this.#fs }
  }

  absolutePath(path: string, context: Context) {
    return result(context, () => {
      const { name, spec } = this.#view(context)
      const file = virtualPath(spec, path)
      // Reject a read-only target before edit reads it or tries to match text.
      if (name && name !== "read" && !writableMount(spec, file))
        throw new FileError("permission_denied", "Cannot modify read-only files")
      return file
    })
  }
  joinPath(parts: string[], context: Context) {
    return this.absolutePath(parts.join("/"), context)
  }
  async canonicalPath(path: string, context: Context): Promise<Result<string, FileError>> {
    const info = await this.fileInfo(path, context)
    return info.ok ? ok(info.value.path) : info
  }
  fileInfo(path: string, context: Context) {
    return result(context, async () => {
      const { spec } = this.#view(context)
      const file = virtualPath(spec, path)
      const entry = await fileStat(spec, file)
      if (!entry) throw new FileError("not_found", `File not found: ${file}`, file)
      return metadata(file, entry)
    })
  }
  exists(path: string, context: Context) {
    return result(context, async () => {
      const { spec } = this.#view(context)
      return Boolean(await fileStat(spec, virtualPath(spec, path)))
    })
  }
  openBinaryReader(path: string, _options: { noFollow?: boolean } | undefined, context: Context) {
    return result(context, async () => {
      const { spec } = this.#view(context)
      const file = virtualPath(spec, path)
      const handle = await openForRead(spec, file)
      if (context.abortSignal?.aborted) {
        await handle.close()
        context.abortSignal.throwIfAborted()
      }
      return reader(file, handle)
    })
  }
  readTextFile(path: string, context: Context) {
    return result(context, () => {
      const { spec, fs } = this.#view(context)
      return fs.readFile(virtualPath(spec, path))
    })
  }
  createDir(path: string, options: { recursive?: boolean } | undefined, context: Context) {
    return result(context, () => {
      const { spec, fs } = this.#view(context)
      return fs.mkdir(virtualPath(spec, path), options)
    })
  }
  writeFile(path: string, content: string | Uint8Array, context: Context) {
    return result(context, async () => {
      const { name, spec, fs } = this.#view(context)
      const file = virtualPath(spec, path)
      const existing = await fileStat(spec, file)
      if (existing?.isDirectory()) throw new FileError("is_directory", "Expected a file", file)
      const parent = posix.dirname(file)
      await fs.mkdir(parent, { recursive: true })
      const temporary = posix.join(parent, `.write-${randomUUID()}`)
      await createPrivateFile(spec, temporary, content, context.abortSignal)
      try {
        if (existing) await fs.chmod(temporary, existing.mode & 0o777)
        context.abortSignal?.throwIfAborted()
        this.authorize(name ?? "write")
        await fs.mv(temporary, file)
      } finally {
        await fs.rm(temporary, { force: true })
      }
    })
  }

  async saveAttachment(filename: string, bytes: Uint8Array, signal?: AbortSignal) {
    return this.runExclusive("read_chat_attachment", signal, async (scoped) => {
      const directory = `${workspace}/telegram-attachments`
      if (!filename || filename.includes("/") || filename === "." || filename === "..")
        throw new Error("Invalid attachment filename")
      const file = `${directory}/${filename}`
      try {
        await this.#fs.mkdir(directory, { recursive: true })
        this.authorize("read_chat_attachment")
        await createPrivateFile(this.spec, file, bytes, scoped)
        return file
      } catch (error) {
        scoped.throwIfAborted()
        if (error instanceof Error && "code" in error && error.code === "EEXIST")
          throw Object.assign(new Error("Attachment already exists"), { code: "EEXIST" })
        throw new Error("Cannot save attachment in workspace directory")
      }
    })
  }

  async cleanup(_context: Context) {
    this.shutdown.abort()
  }

  openTextLineReader = unsupported
  readTextLines = unsupported
  readBinaryFile = unsupported
  appendFile = unsupported
  truncateFile = unsupported
  flushFile = unsupported
  flushDir = unsupported
  renameFile = unsupported
  listDir = unsupported
  openDirReader = unsupported
  watch = unsupported
  remove = unsupported
  createTempDir = unsupported
  createTempFile = unsupported
}
