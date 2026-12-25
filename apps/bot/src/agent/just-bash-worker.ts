import { parentPort, workerData } from "node:worker_threads"
import { Bash } from "just-bash"
import type { MountSpec } from "./restricted-filesystem.js"

// Worker threads run either the TypeScript source (tests) or the compiled module.
const { createFilesystem, workspace }: typeof import("./restricted-filesystem.js") = await import(
  import.meta.url.endsWith(".ts") ? "./restricted-filesystem.ts" : "./restricted-filesystem.js"
)
const { spec, command }: { spec: MountSpec; command: string } = workerData
const shell = new Bash({
  cwd: workspace,
  fs: createFilesystem(spec),
  env: { HOME: workspace },
  executionLimitProfile: "hardened",
})
const { stdout, stderr, exitCode } = await shell.exec(command, { rawScript: true })
parentPort?.postMessage({ stdout, stderr, exitCode })
