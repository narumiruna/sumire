import { randomUUID } from "node:crypto"
import { Worker } from "node:worker_threads"
import type { Context } from "@earendil-works/chord/context"
import {
  type ExecutionEnv,
  ExecutionError,
  err,
  ok,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
} from "@earendil-works/pi-durable/env"
import { createBashTool } from "@earendil-works/pi-durable/tools"
import type { ExecResult } from "just-bash"
import { Type } from "typebox"
import { Semaphore } from "../semaphore.js"
import { RestrictedFiles } from "./restricted-files.js"
import { createPrivateFile } from "./restricted-filesystem.js"

export const maxSeconds = 30
const capacity = new Semaphore(4)
const workerURL = new URL(
  import.meta.url.endsWith(".ts") ? "./just-bash-worker.ts" : "./just-bash-worker.js",
  import.meta.url,
)

export function createJustBashTool(): ReturnType<typeof createBashTool> {
  const bash = createBashTool()
  return {
    ...bash,
    name: "just_bash",
    description: `Run just-bash offline. This chat's /workspace persists. When a canvas is bound, its /threejs/<canvasId>/ is also writable and persistent. Approved /skills are read-only. /tmp is temporary. No host programs, git, gh, otter, Python or Node.js. Returns stdout followed by stderr. Keeps the last 2000 lines or 50KB and saves longer output in the working directory. Maximum: ${maxSeconds} seconds.`,
    structuredOutputSchema: Type.Object({
      output: Type.String({
        description: "Last 2,000 lines or 50 KiB of stdout followed by stderr",
      }),
      truncated: Type.Boolean(),
      fullOutputPath: Type.Optional(Type.String()),
      exitCode: Type.Number(),
    }),
    execute(args, api, context) {
      if (!(api.env instanceof RestrictedExecutionEnv))
        throw new Error("Missing just-bash environment")
      // Keep the same bounded tail for CodeMode instead of rereading the spill file.
      return bash.execute(args, { ...api, outputWindow: undefined }, context)
    },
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

export class RestrictedExecutionEnv extends RestrictedFiles implements ExecutionEnv {
  readonly #workers = new Set<Worker>()

  async exec(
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
      this.shutdown.signal,
      deadline,
      ...(context.abortSignal ? [context.abortSignal] : []),
    ])
    try {
      const result = await this.runExclusive("just_bash", signal, async () => {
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
          const spillPath = `${this.cwd}/.bash-output-${randomUUID()}.txt`
          this.authorize("just_bash")
          await createPrivateFile(this.spec, spillPath, output, signal)
          return { exitCode, spillPath }
        }
        return { exitCode }
      })
      return ok(result)
    } catch {
      if (signal.aborted) {
        if (signal.reason !== deadline.reason)
          return err(new ExecutionError("aborted", "Command aborted"))
        if (timeout !== undefined && timeout <= maxSeconds)
          return err(new ExecutionError("timeout", "Command timed out"))
        return err(
          new ExecutionError("unknown", `just-bash exceeded its ${maxSeconds}-second limit`),
        )
      }
      return err(new ExecutionError("unknown", "Restricted just-bash execution failed"))
    }
  }

  async #run(command: string, signal: AbortSignal) {
    const release = await capacity.acquire(signal)
    try {
      signal.throwIfAborted()
      return await this.#runWorker(command, signal)
    } finally {
      release()
    }
  }

  // Isolate just-bash's global hooks and make CPU-bound commands interruptible.
  async #runWorker(command: string, signal: AbortSignal) {
    const spec = await this.currentSpec()
    signal.throwIfAborted()
    this.authorize("just_bash")
    const worker = new Worker(workerURL, {
      workerData: { command, spec },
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
    await super.cleanup(context)
    await Promise.all([...this.#workers].map((worker) => worker.terminate()))
  }
}
