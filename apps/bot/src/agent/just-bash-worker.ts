import { lstat } from "node:fs/promises"
import { parentPort, workerData } from "node:worker_threads"
import { Bash, InMemoryFs, MountableFs, ReadWriteFs } from "just-bash"

const { cwd, command }: { cwd: string; command: string } = workerData
if (!(await lstat(cwd)).isDirectory()) throw new Error("Expected a workspace directory")

// Keep absolute attachment paths valid without exposing the rest of the host.
const fs = new MountableFs({
  base: new InMemoryFs({}, { maxTotalBytes: 64 * 1024 * 1024 }),
  mounts: [{ mountPoint: cwd, filesystem: new ReadWriteFs({ root: cwd }) }],
})
await fs.mkdir("/tmp", { recursive: true })
const shell = new Bash({ cwd, fs, env: { HOME: cwd }, executionLimitProfile: "hardened" })
const { stdout, stderr, exitCode } = await shell.exec(command, { rawScript: true })
parentPort?.postMessage({ stdout, stderr, exitCode })
