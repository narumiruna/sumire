import { spawn } from "node:child_process"
import { constants } from "node:fs"
import { mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { dirname, join } from "node:path"
import { makeManifest } from "./artifacts.js"
import { receiveFiles, sendFiles, workerSocket } from "./native-channel.js"
import { threeProjectLimits as limits, type ProjectFile } from "./types.js"
import { readResults, readSizedFile, type WorkerRole, workerArgs } from "./worker-phase.js"
import { ThreeProjectWorkerError } from "./worker-progress.js"

const workerRoot = "/opt/worker"

async function execute(
  role: WorkerRole,
  files: ProjectFile[],
  response: ServerResponse,
  signal: AbortSignal,
) {
  if (role === "render") makeManifest(files)
  const cwd = await mkdtemp("/tmp/three-")
  try {
    for (const { path, bytes } of files) {
      const target = join(cwd, "input", path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, bytes, { flag: "wx", signal })
    }
    signal.throwIfAborted()
    // A new PID namespace makes even detached Chromium descendants die with the phase.
    const child = spawn(
      "/usr/bin/unshare",
      [
        "--user",
        "--map-current-user",
        "--pid",
        "--fork",
        "--kill-child",
        "--",
        process.execPath,
        `${workerRoot}/${role}.mjs`,
        ...workerArgs(role, files),
        "--native",
      ],
      {
        cwd,
        env: { HOME: cwd, TMPDIR: cwd, PATH: "/usr/bin:/bin", NODE_ENV: "production" },
        stdio: ["ignore", "pipe", "ignore"],
        signal,
        killSignal: "SIGKILL",
      },
    )
    if (role === "render") child.stdout.pipe(response, { end: false })
    else child.stdout.resume()
    const code = await new Promise<number | null>((resolve) => {
      // On abort, wait for close, not just the initial AbortError.
      child.on("error", () => {})
      child.once("close", resolve)
    })
    signal.throwIfAborted()
    if (code !== 0) return { code: code ?? 15, files: [] }
    const output = await readResults(role, async (path, limit) => {
      signal.throwIfAborted()
      await using file = await open(
        join(cwd, path),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      )
      const info = await file.stat()
      if (!info.isFile() || info.nlink !== 1 || info.size > limit)
        throw new ThreeProjectWorkerError("limit")
      const bytes = await readSizedFile(file, info.size, signal)
      if ((await file.stat()).size !== info.size) throw new ThreeProjectWorkerError("limit")
      return bytes
    })
    signal.throwIfAborted()
    return { code: 0, files: output }
  } finally {
    await rm(cwd, { force: true, recursive: true })
  }
}

async function handle(
  role: WorkerRole,
  req: IncomingMessage,
  res: ServerResponse,
  previous?: Promise<void>,
) {
  const stopped = new AbortController()
  const deadline = AbortSignal.timeout(role === "build" ? limits.buildMs : limits.previewMs)
  const signal = AbortSignal.any([deadline, stopped.signal])
  res.once("close", () => stopped.abort())
  const disconnect = () => req.destroy()
  deadline.addEventListener("abort", disconnect, { once: true })
  try {
    // The bot can issue its next request immediately after disconnecting a cancelled job.
    // Do not start another process until the previous PID namespace and files are gone.
    await previous
    signal.throwIfAborted()
    const input = await receiveFiles(
      req,
      role,
      role === "build" ? limits.sourceBytes : limits.artifactBytes,
    )
    deadline.removeEventListener("abort", disconnect)
    const result = await execute(role, input, res, signal)
    sendFiles(res, result.code, result.files)
  } catch (error) {
    const limit = error instanceof ThreeProjectWorkerError && error.code === "limit"
    if (!res.destroyed) sendFiles(res, deadline.aborted ? 14 : limit ? 11 : 15, [])
  } finally {
    deadline.removeEventListener("abort", disconnect)
  }
}

let active: Promise<void> | undefined
let pending = 0
const server = createServer((req, res) => {
  res.setHeader("Connection", "close")
  if (req.method === "GET" && req.url === "/healthz") return res.writeHead(204).end()
  if (req.method !== "POST" || (req.url !== "/build" && req.url !== "/render"))
    return res.writeHead(404).end()
  if (pending >= 2) return res.writeHead(409).end()
  pending++
  active = handle(req.url === "/build" ? "build" : "render", req, res, active).finally(() => {
    if (--pending === 0) active = undefined
  })
})

await rm(workerSocket, { force: true })
server.listen(workerSocket)
