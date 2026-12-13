import { constants } from "node:fs"
import { lstat, mkdir, mkdtemp, open, opendir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, extname, join } from "node:path"
import { Writable } from "node:stream"
import { ReadonlyProvider, RealFSProvider, VM } from "@earendil-works/gondolin"
import { artifactType, makeManifest } from "./artifacts.js"
import { contentSecurityPolicy } from "./display.js"
import {
  threeProjectLimits as limits,
  type ProjectArtifact,
  type ProjectFile,
  type ProjectPreviewImages,
} from "./types.js"

type WorkerCode =
  | "source"
  | "build"
  | "preview"
  | "asset"
  | "network"
  | "timeout"
  | "limit"
  | "unavailable"
type WorkerRole = "build" | "render"

const renderSteps = [
  "browser",
  "desktop_load",
  "desktop_frame",
  "desktop_idle",
  "desktop_capture",
  "mobile_load",
  "mobile_frame",
  "mobile_idle",
  "mobile_capture",
  "browser_close",
] as const

export type ThreeProjectStage =
  | "source"
  | "build_vm"
  | "build"
  | "artifact"
  | "render_vm"
  | "render_start"
  | (typeof renderSteps)[number]
  | "images"

type ReportStage = (stage: ThreeProjectStage) => void

// Accept only the fixed, ordered protocol. Never buffer or log guest output.
function renderProgress(report: ReportStage) {
  let step = 0
  let offset = 0
  return new Writable({
    write(chunk: Buffer, _encoding, done) {
      for (const byte of chunk) {
        const stage = renderSteps[step]
        if (!stage) break
        if (offset === stage.length && byte === 10) {
          step++
          offset = 0
          report(stage)
        } else if (byte === stage.charCodeAt(offset)) {
          offset++
        } else {
          step = renderSteps.length
          break
        }
      }
      done()
    },
  })
}

export class ThreeProjectWorkerError extends Error {
  constructor(readonly code: WorkerCode) {
    super(`Three.js project worker: ${code}`)
    this.name = "ThreeProjectWorkerError"
  }
}

const maxPath = 240
const maxDepth = 8
const segment = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/u
const privateName =
  /^(?:node_modules|package(?:-lock)?\.json|npm-shrinkwrap\.json|tsconfig(?:\.|$)|vite\.config(?:\.|$)|postcss\.config(?:\.|$))/iu
const sourceTypes = new Set([".js", ".mjs", ".ts", ".css", ".glsl", ".vert", ".frag"])
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
const fileFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

function projectComponents(input: string): string[] {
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
      const bytes = Buffer.alloc(Number(before.size))
      for (let offset = 0; offset < bytes.length; ) {
        signal.throwIfAborted()
        const { bytesRead } = await file.read(
          bytes,
          offset,
          Math.min(64 * 1024, bytes.length - offset),
          offset,
        )
        if (!bytesRead) throw new ThreeProjectWorkerError("source")
        offset += bytesRead
      }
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
  const chunks: Buffer[] = []
  let size = 0
  const stream = await vm.fs.readFileStream(path, { signal, chunkSize: 64 * 1024 })
  try {
    for await (const chunk of stream) {
      signal.throwIfAborted()
      size += chunk.length
      if (size > limit) throw new ThreeProjectWorkerError("limit")
      chunks.push(chunk)
    }
  } finally {
    stream.destroy()
  }
  return Buffer.concat(chunks, size)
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

/** The input staging directory, QEMU process, and writable root disk belong to one phase. */
export class ThreeProjectWorker {
  readonly #stop = new AbortController()
  #active: Promise<unknown> | undefined

  constructor(private readonly imageRoot = "/opt/three-projects") {}

  build(
    workspace: string,
    projectPath: string,
    signal: AbortSignal,
    onStage?: ReportStage,
  ): Promise<ProjectArtifact> {
    return this.#run(signal, onStage, async (signal, report) => {
      const files = await this.#phase(limits.buildMs, signal, async (signal) => {
        report("source")
        const source = await snapshot(workspace, projectPath, signal)
        report("build_vm")
        return this.#withGuest("build", source, signal, async (vm) => {
          report("build")
          await this.#exec(
            vm,
            "build",
            [String(limits.files), String(limits.artifactBytes), String(maxPath)],
            signal,
          )
          report("artifact")
          const raw = await readGuest(
            vm,
            "/tmp/files.json",
            limits.files * (maxPath + 3) + 2,
            signal,
          )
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
            if (typeof name !== "string" || !artifactType(name))
              throw new ThreeProjectWorkerError("build")
            const bytes = await readGuest(vm, `/tmp/result/${name}`, remaining, signal)
            remaining -= bytes.length
            files.push({ path: name, bytes })
          }
          validateFiles(files, "build")
          return files
        })
      })
      return { files, ...(await this.#render(files, signal, report)) }
    })
  }

  preview(
    files: ProjectFile[],
    signal: AbortSignal,
    onStage?: ReportStage,
  ): Promise<ProjectPreviewImages> {
    return this.#run(signal, onStage, (signal, report) => this.#render(files, signal, report))
  }

  async close(): Promise<void> {
    this.#stop.abort(new ThreeProjectWorkerError("unavailable"))
    await this.#active?.catch(() => {})
  }

  async #run<T>(
    caller: AbortSignal,
    onStage: ReportStage | undefined,
    action: (signal: AbortSignal, report: ReportStage) => Promise<T>,
  ): Promise<T> {
    caller.throwIfAborted()
    this.#stop.signal.throwIfAborted()
    if (this.#active) throw new ThreeProjectWorkerError("unavailable")
    const signal = AbortSignal.any([caller, this.#stop.signal])
    const work = action(signal, (stage) => {
      // Set #active and snapshot the input before an observer can re-enter.
      if (onStage)
        void Promise.resolve(stage)
          .then(onStage)
          .catch(() => {})
    })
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
    report: ReportStage,
  ): Promise<ProjectPreviewImages> {
    return this.#phase(limits.previewMs, parent, async (signal) => {
      report("render_vm")
      validateFiles(files, "preview")
      // Take a private copy before the first await. The render guest never receives the source mount.
      const snapshot = files.map(({ path, bytes }) => ({ path, bytes: Buffer.from(bytes) }))
      const params = JSON.stringify({
        files: snapshot.map(({ path }) => [path, artifactType(path)]),
        views: { desktop: limits.desktop, mobile: limits.mobile },
        maxBytes: limits.previewBytes,
        csp: contentSecurityPolicy,
      })
      return this.#withGuest("render", snapshot, signal, async (vm) => {
        report("render_start")
        await this.#exec(vm, "render", [params], signal, renderProgress(report))
        report("images")
        const version = await readGuest(vm, "/tmp/result/browser-version", 32, signal)
        const browserVersion = version.toString("ascii")
        if (!/^\d+\.\d+\.\d+\.\d+$/u.test(browserVersion))
          throw new ThreeProjectWorkerError("preview")
        const desktop = checkPng(
          await readGuest(vm, "/tmp/result/desktop.png", limits.previewBytes, signal),
          limits.desktop,
        )
        const mobile = checkPng(
          await readGuest(
            vm,
            "/tmp/result/mobile.png",
            limits.previewBytes - desktop.length,
            signal,
          ),
          limits.mobile,
        )
        return { desktop, mobile, browserVersion }
      })
    })
  }

  async #phase<T>(
    ms: number,
    parent: AbortSignal,
    action: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(ms)
    const signal = AbortSignal.any([parent, timeout])
    try {
      signal.throwIfAborted()
      const result = await action(signal)
      signal.throwIfAborted()
      return result
    } catch (error) {
      parent.throwIfAborted()
      if (timeout.aborted) throw new ThreeProjectWorkerError("timeout")
      if (error instanceof ThreeProjectWorkerError) throw error
      throw new ThreeProjectWorkerError("unavailable")
    }
  }

  async #withGuest<T>(
    role: WorkerRole,
    files: ProjectFile[],
    signal: AbortSignal,
    action: (vm: VM) => Promise<T>,
  ): Promise<T> {
    const staging = await mkdtemp(join(tmpdir(), "sumire-three-"))
    let vm: VM | undefined
    let closing: Promise<void> | undefined
    const close = () => {
      if (vm && !closing) closing = vm.close()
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
      signal.throwIfAborted()
      vm = new VM({
        memory: role === "build" ? "768M" : "1536M",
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
      return await action(vm)
    } finally {
      signal.removeEventListener("abort", close)
      close()
      try {
        await closing
      } finally {
        await rm(staging, { recursive: true, force: true })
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
    if (result.ok) return
    if (result.exitCode === 11) throw new ThreeProjectWorkerError("limit")
    if (result.exitCode === 12) throw new ThreeProjectWorkerError("asset")
    if (result.exitCode === 13) throw new ThreeProjectWorkerError("network")
    if (result.exitCode === 14) throw new ThreeProjectWorkerError("timeout")
    if (result.exitCode === 10)
      throw new ThreeProjectWorkerError(role === "build" ? "build" : "preview")
    throw new ThreeProjectWorkerError("unavailable")
  }
}
