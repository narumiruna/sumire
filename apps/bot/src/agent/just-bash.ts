import { randomUUID } from "node:crypto"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { Worker } from "node:worker_threads"
import type { Context } from "@earendil-works/chord/context"
import {
  ExecutionError,
  err,
  ok,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
  toError,
} from "@earendil-works/pi-durable/env"
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node"
import { createBashTool } from "@earendil-works/pi-durable/tools"
import type { ExecResult } from "just-bash"
import { Semaphore } from "../semaphore.js"

export const maxSeconds = 30
const capacity = new Semaphore(4)
const workerURL = new URL(
  import.meta.url.endsWith(".ts") ? "./just-bash-worker.ts" : "./just-bash-worker.js",
  import.meta.url,
)

export function createJustBashTool(): ReturnType<typeof createBashTool> {
  const bash = createBashTool({
    prepare(_execution, api) {
      if (!(api.env instanceof JustBashExecutionEnv))
        throw new Error("Missing just-bash environment")
    },
  })
  return {
    ...bash,
    description: `Run just-bash offline. Only this chat's working directory persists. No host programs, git, gh, otter, Python or Node.js. Returns stdout followed by stderr. Keeps the last 2000 lines or 50KB and saves longer output in the working directory. Maximum: ${maxSeconds} seconds.`,
    parameters: {
      ...bash.parameters,
      properties: {
        command: { type: "string", description: "Shell command to execute in just-bash" },
        timeout: {
          type: "number",
          description: `Timeout in seconds (default and maximum: ${maxSeconds})`,
        },
      },
    },
  }
}

/** Keep Pi's file operations, but never dispatch a command to the host shell. */
export class JustBashExecutionEnv extends NodeExecutionEnv {
  readonly #shutdown = new AbortController()
  readonly #workers = new Set<Worker>()

  constructor(
    cwd: string,
    private readonly authorize: () => void,
  ) {
    super({ cwd })
  }

  override async exec(
    command: string | readonly string[],
    options: ShellExecOptions | undefined,
    context: Context,
  ): Promise<Result<ShellExecResult, ExecutionError>> {
    if (typeof command !== "string")
      return err(new ExecutionError("shell_unavailable", "Host programs are not available"))
    const timeout = options?.timeout
    const deadline = AbortSignal.timeout(
      Math.ceil(Math.min(timeout ?? maxSeconds, maxSeconds) * 1000),
    )
    const signal = AbortSignal.any([
      this.#shutdown.signal,
      deadline,
      ...(context.abortSignal ? [context.abortSignal] : []),
    ])
    let release: (() => void) | undefined
    try {
      release = await capacity.acquire(signal)
      signal.throwIfAborted()
      this.authorize()
      const { stdout, stderr, exitCode } = await this.#run(command, signal)
      signal.throwIfAborted()
      if (stdout) options?.onOutput?.(stdout, context, { stream: "stdout" })
      if (stderr) options?.onOutput?.(stderr, context, { stream: "stderr" })
      const output = stdout + stderr
      const spill = options?.spill
      if (
        spill &&
        (Buffer.byteLength(output) > spill.afterBytes ||
          output.split("\n").length - Number(output.endsWith("\n")) > spill.afterLines)
      ) {
        const spillPath = path.join(this.cwd, `.bash-output-${randomUUID()}.txt`)
        await writeFile(spillPath, output, { flag: "wx", mode: 0o600, signal })
        return ok({ exitCode, spillPath })
      }
      return ok({ exitCode })
    } catch (error) {
      if (signal.aborted) {
        if (signal.reason !== deadline.reason)
          return err(new ExecutionError("aborted", "Command aborted"))
        if (timeout !== undefined && timeout <= maxSeconds)
          return err(new ExecutionError("timeout", "Command timed out"))
        return err(
          new ExecutionError("unknown", `just-bash exceeded its ${maxSeconds}-second limit`),
        )
      }
      return err(new ExecutionError("unknown", toError(error).message))
    } finally {
      release?.()
    }
  }

  // Isolate just-bash's global hooks and make CPU-bound commands interruptible.
  async #run(command: string, signal: AbortSignal) {
    const worker = new Worker(workerURL, {
      workerData: { command, cwd: this.cwd },
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    })
    this.#workers.add(worker)
    const stop = () => void worker.terminate()
    signal.addEventListener("abort", stop, { once: true })
    try {
      return await new Promise<ExecResult>((resolve, reject) => {
        worker.once("message", resolve)
        worker.once("error", reject)
        worker.once("exit", () => reject(new Error("just-bash worker exited without a result")))
      })
    } finally {
      signal.removeEventListener("abort", stop)
      await worker.terminate()
      this.#workers.delete(worker)
    }
  }

  override async cleanup(context: Context) {
    this.#shutdown.abort()
    await Promise.all([...this.#workers].map((worker) => worker.terminate()))
    await super.cleanup(context)
  }
}
