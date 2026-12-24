import { isUtf8 } from "node:buffer"
import { constants } from "node:fs"
import { lstat, mkdir, mkdtemp, open, opendir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, extname, join } from "node:path"
import type { Writable } from "node:stream"
import type { VM } from "@earendil-works/gondolin"
import { artifactType, makeManifest } from "./artifacts.js"
import { runNative } from "./native-channel.js"
import {
  threeProjectLimits as limits,
  type ProjectArtifact,
  type ProjectFile,
  type ProjectPreviewImages,
  type ProjectSource,
} from "./types.js"
import {
  checkExit,
  maxPath,
  readResults,
  readSizedFile,
  segment,
  type WorkerRole,
  workerArgs,
} from "./worker-phase.js"

import {
  type ReportStage,
  renderProgress,
  ThreeProjectWorkerError,
  type WorkerCode,
  WorkerProgress,
} from "./worker-progress.js"

export {
  type ReportStage,
  type ThreeProjectStage,
  ThreeProjectWorkerError,
  type WorkerDetails,
} from "./worker-progress.js"

type RunPhase = (stdout?: Writable) => Promise<ProjectFile[]>
const maxDepth = 8
const privateName =
  /^(?:node_modules|package(?:-lock)?\.json|npm-shrinkwrap\.json|tsconfig(?:\.|$)|vite\.config(?:\.|$)|postcss\.config(?:\.|$))/iu
const sourceTypes = new Set([".js", ".mjs", ".ts", ".css", ".glsl", ".vert", ".frag"])
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
const fileFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

export function projectComponents(input: string): string[] {
  if ([".", "./", "/workspace", "/workspace/"].includes(input)) return []
  const relative = input.replace(/^(?:\/workspace\/|\.\/)/u, "")
  const parts = relative.split("/")
  if (
    input.length > maxPath ||
    parts.length > maxDepth ||
    parts.some((part) => !segment.test(part) || privateName.test(part))
  ) {
    throw new ThreeProjectWorkerError("source")
  }
  return parts
}

// Keep only editable text from the exact build input, never public assets or generated files.
export function projectSource(
  projectPath: string,
  input: ProjectFile[],
): ProjectSource | undefined {
  const files: ProjectSource["files"] = []
  let total = 0
  for (const { path, bytes } of input) {
    if (
      path !== "index.html" &&
      !(path.startsWith("src/") && sourceTypes.has(extname(path).toLowerCase()))
    )
      continue
    total += bytes.length
    if (total > 1024 * 1024 || !isUtf8(bytes) || bytes.includes(0)) return
    files.push({ path, content: bytes.toString("utf8") })
  }
  return { projectPath, files }
}

async function snapshot(
  workspace: string,
  input: string,
  signal: AbortSignal,
): Promise<ProjectFile[]> {
  // Linux /proc lets us open every component relative to an already-checked directory.
  // Checking realpath before opening a pathname does not prevent a concurrent symlink swap.
  if (process.platform !== "linux") throw new ThreeProjectWorkerError("unavailable")
  const directories = []
  const files: ProjectFile[] = []
  let total = 0
  let dirs = 0
  try {
    let dir = await open(workspace, directoryFlags)
    directories.push(dir)
    const device = (await dir.stat({ bigint: true })).dev
    for (const part of projectComponents(input)) {
      signal.throwIfAborted()
      dir = await open(`/proc/self/fd/${dir.fd}/${part}`, directoryFlags)
      directories.push(dir)
      if ((await dir.stat({ bigint: true })).dev !== device)
        throw new ThreeProjectWorkerError("source")
    }
    const base = `/proc/self/fd/${dir.fd}`

    async function read(from: string, path: string) {
      signal.throwIfAborted()
      if (files.length >= limits.files) throw new ThreeProjectWorkerError("limit")
      const seen = await lstat(from, { bigint: true })
      if (!seen.isFile() || seen.nlink !== 1n || seen.dev !== device)
        throw new ThreeProjectWorkerError("source")
      await using file = await open(from, fileFlags)
      const before = await file.stat({ bigint: true })
      if (
        !before.isFile() ||
        before.nlink !== 1n ||
        before.ino !== seen.ino ||
        before.dev !== device
      )
        throw new ThreeProjectWorkerError("source")
      if (before.size > BigInt(limits.sourceBytes - total))
        throw new ThreeProjectWorkerError("limit")
      const bytes = await readSizedFile(file, Number(before.size), signal)
      const after = await file.stat({ bigint: true })
      if (before.ctimeNs !== after.ctimeNs || before.size !== after.size)
        throw new ThreeProjectWorkerError("source")
      files.push({ path, bytes })
      total += bytes.length
    }

    async function walk(from: string, prefix: string, depth: number) {
      signal.throwIfAborted()
      if (++dirs > limits.files || depth > maxDepth) throw new ThreeProjectWorkerError("limit")
      await using directory = await open(from, directoryFlags)
      if ((await directory.stat({ bigint: true })).dev !== device)
        throw new ThreeProjectWorkerError("source")
      const base = `/proc/self/fd/${directory.fd}`
      const names = new Set<string>()
      for await (const entry of await opendir(base)) {
        signal.throwIfAborted()
        const file = `${prefix}/${entry.name}`
        const folded = entry.name.toLowerCase()
        if (
          file.length > maxPath ||
          !segment.test(entry.name) ||
          privateName.test(entry.name) ||
          names.has(folded)
        ) {
          throw new ThreeProjectWorkerError("source")
        }
        names.add(folded)
        if (entry.isDirectory()) await walk(`${base}/${entry.name}`, file, depth + 1)
        else if (entry.isFile()) {
          const extension = extname(entry.name).toLowerCase()
          const module = prefix.startsWith("src") && sourceTypes.has(extension)
          const asset = artifactType(file) && extension !== ".js" && extension !== ".mjs"
          if (!module && !asset) throw new ThreeProjectWorkerError("source")
          await read(`${base}/${entry.name}`, file)
        } else throw new ThreeProjectWorkerError("source")
      }
    }

    await read(`${base}/index.html`, "index.html")
    if (!files[0]?.bytes.length) throw new ThreeProjectWorkerError("source")
    await walk(`${base}/src`, "src", 1)
    const publicDir = await lstat(`${base}/public`).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
    })
    if (publicDir) await walk(`${base}/public`, "public", 1)
    return files
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ThreeProjectWorkerError) throw error
    throw new ThreeProjectWorkerError("source")
  } finally {
    await Promise.all(directories.map((dir) => dir.close()))
  }
}

async function readGuest(
  vm: VM,
  path: string,
  limit: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const bytes = Buffer.alloc(limit)
  let size = 0
  const stream = await vm.fs.readFileStream(path, { signal, chunkSize: 256 * 1024 })
  try {
    for await (const chunk of stream) {
      signal.throwIfAborted()
      if (size + chunk.length > limit) throw new ThreeProjectWorkerError("limit")
      bytes.set(chunk, size)
      size += chunk.length
    }
  } finally {
    stream.destroy()
  }
  return bytes.subarray(0, size)
}

function validateFiles(files: ProjectFile[], code: WorkerCode): void {
  if (
    files.length > limits.files ||
    files.reduce((total, file) => total + file.bytes.length, 0) > limits.artifactBytes
  )
    throw new ThreeProjectWorkerError("limit")
  try {
    makeManifest(files)
  } catch {
    throw new ThreeProjectWorkerError(code)
  }
}

function checkPng(bytes: Buffer, { width, height }: { width: number; height: number }): Buffer {
  if (
    bytes.length < 33 ||
    bytes.readBigUInt64BE(0) !== 0x89504e470d0a1a0an ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString("ascii", 12, 16) !== "IHDR" ||
    bytes.readUInt32BE(16) !== width ||
    bytes.readUInt32BE(20) !== height
  )
    throw new ThreeProjectWorkerError("preview")
  return bytes
}

/** The bot owns admission, deadlines, input snapshots and output validation on both backends. */
export class ThreeProjectWorker {
  readonly #stop = new AbortController()
  #active: Promise<unknown> | undefined

  private readonly backend: "qemu" | "native"
  private readonly imageRoot: string

  constructor(options: { backend: "qemu" | "native" } | string = "/opt/three-projects") {
    this.backend = typeof options === "string" ? "qemu" : options.backend
    this.imageRoot = typeof options === "string" ? options : "/opt/three-projects"
  }

  build(
    workspace: string,
    projectPath: string,
    signal: AbortSignal,
    onStage?: ReportStage,
    includeSource = false,
  ): Promise<ProjectArtifact> {
    return this.#run(signal, onStage, async (signal, report) => {
      let editable: ProjectSource | undefined
      const files = await this.#phase(limits.buildMs, signal, report, async (signal) => {
        report.start("source")
        const source = await snapshot(workspace, projectPath, signal)
        if (includeSource) editable = projectSource(projectPath, source)
        report.start(this.backend === "native" ? "build_native" : "build_vm")
        return this.#withWorker("build", source, signal, report, async (run) => {
          report.start("build")
          const files = await run()
          report.start("artifact")
          validateFiles(files, "build")
          return files
        })
      })
      return {
        files,
        ...(editable && { source: editable }),
        ...(await this.#render(files, signal, report, "build")),
      }
    })
  }

  preview(
    files: ProjectFile[],
    signal: AbortSignal,
    onStage?: ReportStage,
  ): Promise<ProjectPreviewImages> {
    return this.#run(signal, onStage, (signal, report) =>
      this.#render(files, signal, report, "preview"),
    )
  }

  async close(): Promise<void> {
    this.#stop.abort(new ThreeProjectWorkerError("unavailable"))
    await this.#active?.catch(() => {})
  }

  async #run<T>(
    caller: AbortSignal,
    onStage: ReportStage | undefined,
    action: (signal: AbortSignal, report: WorkerProgress) => Promise<T>,
  ): Promise<T> {
    caller.throwIfAborted()
    this.#stop.signal.throwIfAborted()
    if (this.#active) throw ThreeProjectWorkerError.busy()
    const signal = AbortSignal.any([caller, this.#stop.signal])
    const work = action(signal, new WorkerProgress(onStage, this.backend))
    this.#active = work
    try {
      const result = await work
      signal.throwIfAborted()
      return result
    } finally {
      this.#active = undefined
    }
  }

  #render(
    files: ProjectFile[],
    parent: AbortSignal,
    report: WorkerProgress,
    source: "build" | "preview",
  ): Promise<ProjectPreviewImages> {
    return this.#phase(limits.previewMs, parent, report, async (signal) => {
      report.start(this.backend === "native" ? "render_native" : "render_vm")
      // Fresh build results are already private and validated. Snapshot
      // caller-owned preview data before the first await.
      if (source === "preview") {
        validateFiles(files, "preview")
        files = files.map(({ path, bytes }) => ({ path, bytes: Buffer.from(bytes) }))
      }
      return this.#withWorker("render", files, signal, report, async (run) => {
        report.start("render_start")
        const markers = renderProgress(report, signal)
        let output: ProjectFile[]
        try {
          output = await run(markers.stdout)
        } finally {
          markers.finish()
        }
        if (report.first) throw report.first
        report.start("images")
        const [version, desktop, mobile] = output
        if (
          output.length !== 3 ||
          version?.path !== "browser-version" ||
          version.bytes.length > 32 ||
          desktop?.path !== "desktop.png" ||
          mobile?.path !== "mobile.png"
        )
          throw new ThreeProjectWorkerError("preview")
        if (desktop.bytes.length + mobile.bytes.length > limits.previewBytes)
          throw new ThreeProjectWorkerError("limit")
        const browserVersion = version.bytes.toString("ascii")
        if (!/^\d+\.\d+\.\d+\.\d+$/u.test(browserVersion))
          throw new ThreeProjectWorkerError("preview")
        return {
          desktop: checkPng(desktop.bytes, limits.desktop),
          mobile: checkPng(mobile.bytes, limits.mobile),
          browserVersion,
        }
      })
    })
  }

  async #phase<T>(
    ms: number,
    parent: AbortSignal,
    report: WorkerProgress,
    action: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    report.phase(ms)
    const timeout = AbortSignal.timeout(ms)
    const signal = AbortSignal.any([parent, timeout])
    const abort = () => {
      if (timeout.aborted) report.fail(new ThreeProjectWorkerError("timeout"), "host_timeout")
      else report.fail(parent.reason, this.#stop.signal.aborted ? report.interruption : "cancelled")
    }
    signal.addEventListener("abort", abort, { once: true })
    try {
      signal.throwIfAborted()
      const result = await action(signal)
      if (report.first) throw report.first
      signal.throwIfAborted()
      return result
    } catch (error) {
      if (!report.first) report.fail(error)
      parent.throwIfAborted()
      throw report.first
    } finally {
      signal.removeEventListener("abort", abort)
    }
  }

  async #withWorker<T>(
    role: WorkerRole,
    files: ProjectFile[],
    signal: AbortSignal,
    report: WorkerProgress,
    action: (run: RunPhase) => Promise<T>,
  ): Promise<T> {
    if (this.backend === "native") {
      return action((stdout) => runNative(role, files, signal, stdout))
    }
    const staging = await mkdtemp(join(tmpdir(), "sumire-three-"))
    let vm: VM | undefined
    let closing: Promise<void> | undefined
    const close = () => {
      if (vm && !closing) {
        report.start(`${role}_vm_close`)
        const guest = vm
        closing = Promise.resolve().then(() => guest.close())
      }
      closing?.catch(() => {})
    }
    signal.addEventListener("abort", close, { once: true })
    try {
      for (const { path, bytes } of files) {
        signal.throwIfAborted()
        const target = join(staging, path)
        await mkdir(dirname(target), { recursive: true, mode: 0o700 })
        await writeFile(target, bytes, { flag: "wx", mode: 0o600, signal })
      }
      const { ReadonlyProvider, RealFSProvider, VM } = await import("@earendil-works/gondolin")
      signal.throwIfAborted()
      // Add space for the output tmpfs or the browser's asset buffers.
      const mib = limits.artifactBytes / (1024 * 1024)
      vm = new VM({
        memory: `${role === "build" ? 768 + mib : 1536 + 2 * mib}M`,
        cpus: 2,
        startTimeoutMs: 35_000,
        sessionLabel: `sumire Three.js ${role}`,
        sandbox: { vmm: "qemu", imagePath: join(this.imageRoot, role), netEnabled: false },
        rootfs: { mode: "cow" },
        vfs: {
          mounts: {
            [role === "build" ? "/input" : "/artifact"]: new ReadonlyProvider(
              new RealFSProvider(staging),
            ),
          },
        },
        debugLog: null,
      })
      await vm.start()
      signal.throwIfAborted()
      const guest = vm
      return await action(async (stdout) => {
        await this.#exec(guest, role, workerArgs(role, files), signal, stdout)
        return readResults(role, (path, limit) => readGuest(guest, `/tmp/${path}`, limit, signal))
      })
    } catch (error) {
      if (!signal.aborted && !report.first) report.fail(error)
      throw error
    } finally {
      signal.removeEventListener("abort", close)
      close()
      try {
        try {
          await closing
        } finally {
          await rm(staging, { recursive: true, force: true })
        }
      } catch (error) {
        report.fail(error, "cleanup")
      }
    }
  }

  async #exec(
    vm: VM,
    role: WorkerRole,
    args: string[],
    signal: AbortSignal,
    stdout?: Writable,
  ): Promise<void> {
    const result = await vm.exec(
      [
        "/usr/bin/env",
        "-i",
        "HOME=/tmp",
        "PATH=/usr/bin:/bin",
        "NODE_ENV=production",
        "/usr/bin/node",
        `/opt/worker/${role}.mjs`,
        ...args,
      ],
      { cwd: "/opt/worker", signal, stdout: stdout ?? "ignore", stderr: "ignore" },
    )
    signal.throwIfAborted()
    checkExit(role, result.ok ? 0 : result.exitCode || null)
  }
}
