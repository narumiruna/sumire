import { type CodemodeRun, CodemodeSandbox } from "@earendil-works/pi-codemode"
import { z } from "zod"
import type { CodemodeBinding, VmEvent } from "./codemode.js"

class NodeSandbox extends CodemodeSandbox {
  private readonly exits: Promise<void>[] = []
  private stopped = false

  constructor() {
    super({
      memoryLimitBytes: 256 * 1024 * 1024,
      acquireWorker: () => {
        // Cancellation may have won while the launcher was loading QuickJS.
        if (this.stopped) throw new Error("Codemode sandbox closed")
        return () => {}
      },
      onWorkerStarted: (exited) => this.exits.push(exited),
    })
  }

  override async close() {
    this.stopped = true
    // Upstream unreferences the worker before its exit event. Keep shutdown alive until exit.
    const keepAlive = setInterval(() => {}, 1_000)
    try {
      await super.close()
      await Promise.all(this.exits)
    } finally {
      clearInterval(keepAlive)
    }
  }
}

export function createNodeSandbox(): CodemodeSandbox {
  return new NodeSandbox()
}

const identity = z.object({ id: z.uuid() })
const start = identity.extend({
  deadline: z.int().positive(),
  code: z.string(),
  input: z.object({
    startedAt: z.number().nonnegative(),
    seed: z.uint32(),
    tools: z
      .array(
        z.object({
          name: z.string(),
          jsName: z.string().optional(),
          description: z.string().optional(),
        }),
      )
      .optional(),
    globals: z.array(z.object({ name: z.string(), spread: z.boolean().optional() })).optional(),
    pendingNamespaces: z.array(z.string()).optional(),
    store: z.record(z.string(), z.unknown()).optional(),
  }),
})
const answer = identity.extend({
  delivery: z.tuple([
    z.int().positive(),
    z.number(),
    z.int().positive(),
    z.discriminatedUnion("ok", [
      z.object({ ok: z.literal(true), value: z.unknown().optional() }),
      z.object({
        ok: z.literal(false),
        message: z.string(),
        properties: z.record(z.string(), z.unknown()).optional(),
      }),
    ]),
  ]),
})

/** Nothing here schedules a tool or stores its result. Each poll drains one ordered callback batch. */
class Vm {
  private readonly sandbox = createNodeSandbox()
  private readonly run: CodemodeRun
  private readonly events: VmEvent[] = []
  private readonly lease: NodeJS.Timeout
  private wake?: () => void
  private closing?: Promise<void>

  constructor(
    readonly binding: CodemodeBinding,
    { code, input, deadline }: z.infer<typeof start>,
    timeoutMs: number,
    private readonly release: () => void,
  ) {
    const remaining = Math.min(timeoutMs, deadline - Date.now())
    if (remaining <= 0) throw new Error("Expired Codemode run")
    this.run = this.sandbox.start(code, {
      ...input,
      timeoutMs: remaining,
      onStarted: (fingerprint) => this.push({ type: "started", fingerprint }),
      onCall: (call) => this.push({ type: "call", call }),
      onIdle: (seq, issued) => this.push({ type: "idle", seq, issued }),
    })
    void this.run.result.then((result) => this.push({ type: "result", result }))
    // A lost Worker cannot strand a QuickJS thread or its output until a long script deadline.
    this.lease = setTimeout(() => void this.close(), 20_000).unref()
  }

  private push(event: VmEvent) {
    if (this.closing) return
    if (this.events.length >= 1_024) {
      void this.close()
      return
    }
    this.events.push(event)
    // A VM turn usually emits several calls followed by idle. Flush that burst in one poll.
    if (this.events.length === 1 && this.wake) setImmediate(this.wake)
  }

  async poll() {
    if (this.wake || this.closing) throw new Error("Codemode run is unavailable")
    this.lease.refresh()
    if (!this.events.length) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5_000)
        this.wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
      this.wake = undefined
    }
    if (this.closing) throw new Error("Codemode run closed")
    return this.events.splice(0)
  }

  deliver(data: unknown) {
    if (this.closing) throw new Error("Codemode run closed")
    const [seq, now, id, outcome] = answer.parse(data).delivery
    this.run.deliver(seq, now, id, outcome.ok ? { ok: true, value: outcome.value } : outcome)
  }

  close() {
    clearTimeout(this.lease)
    this.wake?.()
    this.closing ??= this.sandbox.close().finally(this.release)
    return this.closing
  }
}

/** One host per authorized chat. The HTTP bridge authenticates each operation before dispatch. */
export class CodemodeHost {
  private readonly runs = new Map<string, Vm>()
  private closed = false

  constructor(private readonly timeoutMs: number) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
      throw new Error("Invalid Codemode timeout")
  }

  async call(op: string, data: unknown, binding: CodemodeBinding): Promise<unknown> {
    if (this.closed) throw new Error("Codemode host closed")
    const { id } = identity.parse(data)
    const vm = this.runs.get(id)
    if (op === "codemode.start") {
      if (vm || this.runs.size >= 4) throw new Error("Codemode run already active or at capacity")
      const next = new Vm({ ...binding }, start.parse(data), this.timeoutMs, () =>
        this.runs.delete(id),
      )
      this.runs.set(id, next)
      return next.poll()
    }
    if (
      !vm ||
      vm.binding.conversationId !== binding.conversationId ||
      vm.binding.taskId !== binding.taskId ||
      vm.binding.callId !== binding.callId
    )
      throw new Error("Unknown Codemode run")
    switch (op) {
      case "codemode.poll":
        return vm.poll()
      case "codemode.deliver":
        vm.deliver(data)
        return null
      case "codemode.close":
        await vm.close()
        return null
      default:
        throw new Error("Invalid Codemode operation")
    }
  }

  async close() {
    this.closed = true
    await Promise.all([...this.runs.values()].map((vm) => vm.close()))
  }
}
