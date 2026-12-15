import { randomUUID } from "node:crypto"
import {
  awaitWithContext,
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/chord/context"
import { OutputBuffer } from "@earendil-works/chord/output"
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation"
import type {
  JsonObject,
  ToolDiagnostic,
  ToolExecutionApi,
  ToolRegistration,
  Tx,
} from "@earendil-works/pi-durable"
import type { ExecutionEnv } from "@earendil-works/pi-durable/env"
import { z } from "zod"
import {
  commitTimeout,
  isObject,
  maxSteps,
  ToolCommitUnconfirmed,
  type ToolReply,
  type ToolScope,
  toolTimeout,
} from "./tool-protocol.js"
import { toolTransaction } from "./tool-transaction.js"
import { limit } from "./wire.js"

type Options = {
  lookup(name: string): ToolRegistration | undefined
  authorize(name: string): void
  models: ToolExecutionApi["models"]
  env?: () => ExecutionEnv
}
const identity = z.object({ id: z.uuid(), name: z.string().min(1).max(1024) })
const start = identity.extend({
  args: z.custom<JsonObject>(isObject),
  model: z.object({ provider: z.string(), modelId: z.string() }).optional(),
  outputWindow: z
    .object({
      maxBytes: z.int().positive(),
      maxLines: z.int().positive(),
      minIntervalMs: z.number().nonnegative(),
      bytesPerSecond: z.number().positive(),
    })
    .optional(),
})
const step = identity.extend({ next: z.uuid(), value: z.unknown().optional() })
type Start = z.infer<typeof start>
type Continue = Exclude<ToolReply, { kind: "done" }>

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill
  })
  return { promise, resolve }
}

/** One in-flight POST or one outstanding continuation, never both. */
class Invocation {
  readonly controller = new AbortController()
  readonly context = withAbortSignal(this.controller.signal, BACKGROUND_CONTEXT)
  readonly deadline = setTimeout(() => this.abort(), toolTimeout).unref()
  private idle?: NodeJS.Timeout
  private outgoing = deferred<ToolReply>()
  private incoming?: ReturnType<typeof deferred<unknown>>
  private last?: Continue
  private steps = 0

  constructor(
    readonly name: string,
    readonly scope: ToolScope,
  ) {}

  abort() {
    clearTimeout(this.deadline)
    clearTimeout(this.idle)
    this.controller.abort()
  }

  /** A lost acknowledgement must not let a tool compensate a possibly committed write. */
  private async exchange(message: Continue) {
    this.controller.signal.throwIfAborted()
    if (this.incoming) throw new Error("Concurrent tool transaction operations are not supported")
    this.incoming = deferred<unknown>()
    this.outgoing.resolve(message)
    try {
      return await awaitWithContext(this.incoming.promise, this.context)
    } catch (error) {
      if (message.kind === "apply" && message.changes.length) throw new ToolCommitUnconfirmed()
      throw error
    }
  }

  resume(data: unknown) {
    const { next, value } = step.parse(data)
    if (!this.last || next !== this.last.next) throw new Error("Invalid tool continuation")
    clearTimeout(this.idle)
    if (this.last.kind !== "wait") {
      this.outgoing = deferred<ToolReply>()
      this.incoming?.resolve(value)
      this.incoming = undefined
    }
    this.last = undefined
  }

  async respond(signal: AbortSignal, authorize: () => void) {
    const disconnect = () => this.abort()
    signal.addEventListener("abort", disconnect, { once: true })
    const heartbeat = deferred<ToolReply>()
    const timer = setTimeout(() => heartbeat.resolve({ kind: "wait", next: randomUUID() }), 20_000)
    try {
      const reply = await awaitWithContext(
        Promise.race([this.outgoing.promise, heartbeat.promise]),
        this.context,
      )
      authorize()
      if (++this.steps > maxSteps) throw new Error("Too many tool requests")
      const json = JSON.stringify(reply)
      if (Buffer.byteLength(json) > limit) throw new Error("Tool response too large")
      if (reply.kind !== "done") {
        this.last = reply
        this.idle = setTimeout(() => this.abort(), commitTimeout).unref()
      }
      return {
        response: new Response(json, { headers: { "content-type": "application/json" } }),
        done: reply.kind === "done",
      }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener("abort", disconnect)
    }
  }

  async run(input: Start, tool: ToolRegistration, options: Options) {
    const { scope, context } = this
    // Match Pi Durable's default limits. Never let a client enlarge the tool's window.
    const limits = {
      maxBytes: tool.outputLimits?.maxBytes ?? 50 * 1024,
      maxLines: tool.outputLimits?.maxLines ?? 2000,
      retain: tool.outputLimits?.retain ?? "head",
    }
    const output = new OutputBuffer(limits)
    const diagnostics: ToolDiagnostic[] = []
    const commit: ToolExecutionApi["commit"] = async <T>(
      change: (tx: Tx) => T | Promise<T>,
      ctx: typeof context,
    ) => {
      ctx.abortSignal?.throwIfAborted()
      await this.exchange({ kind: "commit", next: randomUUID() })
      const draft = toolTransaction(scope, (read) =>
        this.exchange({ kind: "read", next: randomUUID(), read }),
      )
      let result: T
      try {
        result = await change(draft.tx)
        ctx.abortSignal?.throwIfAborted()
      } catch (error) {
        await this.exchange({ kind: "rollback", next: randomUUID() })
        throw error
      }
      await this.exchange({ kind: "apply", next: randomUUID(), changes: draft.changes() })
      return result
    }
    const window = input.outputWindow
    try {
      if (
        window &&
        (limits.retain !== "tail" ||
          window.maxBytes !== limits.maxBytes ||
          window.maxLines !== limits.maxLines)
      )
        throw new Error("Tool output window mismatch")
      const args = validateToolArguments(tool, {
        type: "toolCall",
        name: tool.name,
        id: scope.callId,
        arguments: input.args,
      })
      const api = {
        ...scope,
        agent: async () => ({ model: input.model }),
        models: options.models,
        env: options.env?.(),
        now: Date.now,
        outputWindow: window,
        output: output.push.bind(output),
        retainedOutput: () => {
          const retained = output.snapshot()
          return { text: retained.text, truncated: retained.droppedBytes > 0 }
        },
        diagnostic: (item: ToolDiagnostic) => {
          if (diagnostics.length >= 256) throw new Error("Too many tool diagnostics")
          diagnostics.push(item)
        },
        commit,
      } as unknown as ToolExecutionApi
      this.controller.signal.throwIfAborted()
      options.authorize(tool.name)
      const result = await tool.execute(args, api, context)
      if (result.kind !== undefined) throw new Error("Remote tools cannot park")
      output.end()
      this.outgoing.resolve({ kind: "done", result, output: output.snapshot(), diagnostics })
    } catch (error) {
      output.end()
      this.outgoing.resolve({
        kind: "done",
        output: output.snapshot(),
        diagnostics,
        error: error instanceof Error ? error.message.slice(0, 4096) : "Tool failed",
      })
    }
  }
}

/** One host per authenticated chat and policy epoch. No registry or environment crosses the wire. */
export class ToolHost {
  private readonly calls = new Map<string, Invocation>()
  private closed = false
  constructor(private readonly options: Options) {}

  async handle(
    op: string,
    data: unknown,
    signal: AbortSignal,
    scope: ToolScope,
  ): Promise<Response> {
    signal.throwIfAborted()
    if (this.closed) throw new Error("Tool host closed")
    const { id, name } = identity.parse(data)
    let call = this.calls.get(id)
    const authorize = () => this.options.authorize(name)
    if (op === "tool.start") {
      if (
        call ||
        this.calls.size >= 64 ||
        [...this.calls.values()].some((active) => active.scope.taskId === scope.taskId)
      )
        throw new Error("Duplicate or excess tool invocation")
      authorize()
      const input = start.parse(data)
      const tool = this.options.lookup(name)
      if (!tool || tool.name !== name) throw new Error("Tool unavailable")
      call = new Invocation(name, scope)
      this.calls.set(id, call)
      call.controller.signal.addEventListener("abort", () => this.calls.delete(id), { once: true })
      void call.run(input, tool, this.options).catch(() => call?.abort())
    } else {
      if (
        !call ||
        name !== call.name ||
        scope.taskId !== call.scope.taskId ||
        scope.conversationId !== call.scope.conversationId ||
        scope.callId !== call.scope.callId
      )
        throw new Error("Tool scope mismatch")
      try {
        authorize()
      } catch (error) {
        call.abort()
        throw error
      }
      if (op === "tool.abort") {
        call.abort()
        return new Response(null, { status: 204 })
      }
      if (op !== "tool.step") throw new Error("Unknown tool request")
      call.resume(data)
    }
    try {
      const { response, done } = await call.respond(signal, authorize)
      if (done) call.abort()
      return response
    } catch (error) {
      call.abort()
      throw error
    }
  }

  close() {
    this.closed = true
    for (const call of this.calls.values()) call.abort()
  }
}
