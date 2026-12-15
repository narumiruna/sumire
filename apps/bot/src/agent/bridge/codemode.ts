import type {
  CodemodeResult,
  CodemodeRun,
  CodemodeRunOptions,
} from "@earendil-works/pi-codemode/portable"
import { z } from "zod"
import type { ToolScope } from "./tool-protocol.js"

/** Keep the same object across all operations: it keys the Worker’s admitted request scope. */
export type CodemodeBinding = ToolScope
export type CodemodeCall = (
  op: string,
  data: unknown,
  signal: AbortSignal,
  binding: CodemodeBinding,
) => Promise<unknown>

const count = z.int().nonnegative()
const progress = z.object({ seq: count, issued: count })
const runResult = z.object({
  during: progress.optional(),
  calls: z.array(
    z.object({
      name: z.string(),
      status: z.enum(["ok", "error", "cancelled"]),
      durationMs: z.number(),
    }),
  ),
  output: z.array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("text"), text: z.string(), console: z.literal(true).optional() }),
      z.object({ type: z.literal("image"), data: z.string(), mimeType: z.string() }),
    ]),
  ),
})
const result = z.discriminatedUnion("ok", [
  runResult.extend({
    ok: z.literal(true),
    value: z.unknown().optional(),
    storeWrites: z.object({ set: z.record(z.string(), z.unknown()), delete: z.array(z.string()) }),
  }),
  runResult.extend({
    ok: z.literal(false),
    error: z.object({
      kind: z.enum(["script", "timeout", "sandbox", "aborted"]),
      message: z.string(),
      name: z.string().optional(),
      stack: z.string().optional(),
    }),
  }),
])
// Validate a whole batch before releasing any of its callbacks to Pi. An unexpected Node
// shutdown is a broken transport, not an "aborted" decision owned by the Worker context.
const events = z
  .array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("started"), fingerprint: z.string() }),
      z.object({
        type: z.literal("call"),
        call: z.object({
          id: z.int().positive(),
          target: z.enum(["tool", "global"]),
          name: z.string(),
          args: z.unknown().optional(),
        }),
      }),
      progress.extend({ type: z.literal("idle") }),
      z.object({ type: z.literal("result"), result }),
    ]),
  )
  .max(1_024)
export type VmEvent = z.infer<typeof events>[number]

/** One ephemeral VM per attempt. Only Pi Durable answers callbacks, including on replay. */
export function createRemoteSandbox(
  call: CodemodeCall,
  binding: CodemodeBinding,
  hostDeadline: number,
) {
  const id = crypto.randomUUID()
  const stop = new AbortController()
  let started = false
  return {
    start(code: string, options: CodemodeRunOptions): CodemodeRun {
      const { signal: parent, timeoutMs, onCall, onStarted, onIdle, ...input } = options
      if (started || stop.signal.aborted) throw new Error("Codemode sandbox already used")
      if (!timeoutMs || !Number.isFinite(timeoutMs) || timeoutMs < 0)
        throw new Error("Codemode requires a deadline")
      const deadline = Math.min(hostDeadline, Date.now() + timeoutMs)
      // Give Node one second to return partial output after its hard VM timeout. No new
      // callbacks or success are accepted in this transport-only grace period.
      const timeout = AbortSignal.timeout(timeoutMs + 1_000)
      const signal = AbortSignal.any([timeout, stop.signal, ...(parent ? [parent] : [])])
      let finished = false
      const receive = async (): Promise<CodemodeResult> => {
        signal.throwIfAborted()
        started = true
        let batch = await call("codemode.start", { id, code, deadline, input }, signal, binding)
        for (;;) {
          signal.throwIfAborted()
          for (const event of events.parse(batch)) {
            signal.throwIfAborted()
            if (Date.now() >= deadline) {
              if (event.type !== "result") continue
              return {
                ok: false,
                error: { kind: "timeout", message: "Codemode execution timed out" },
                output: event.result.output,
                calls: event.result.calls,
              }
            }
            switch (event.type) {
              case "started":
                onStarted?.(event.fingerprint)
                break
              case "call":
                onCall({ ...event.call, args: event.call.args })
                break
              case "idle":
                onIdle?.(event.seq, event.issued)
                break
              case "result":
                if (!event.result.ok && event.result.error.kind === "aborted")
                  throw new Error("Remote Codemode run stopped")
                return event.result.ok
                  ? { ...event.result, value: event.result.value }
                  : event.result
            }
          }
          batch = await call("codemode.poll", { id }, signal, binding)
        }
      }

      // Never wait for the other end of a long poll to notice cancellation or a failed delivery.
      const aborted = new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true })
      })
      const result = Promise.race([receive(), aborted])
        .catch(
          (): CodemodeResult => ({
            ok: false,
            error: parent?.aborted
              ? { kind: "aborted", message: "Codemode execution aborted" }
              : Date.now() >= deadline
                ? { kind: "timeout", message: "Codemode execution timed out" }
                : { kind: "sandbox", message: "Codemode VM transport failed" },
            output: [],
            calls: [],
          }),
        )
        .finally(() => {
          finished = true
          stop.abort()
        })

      // Backpressure on deliveries must not block polling: multiple tools can be in flight.
      let sending = Promise.resolve()
      return {
        result,
        get finished() {
          return finished
        },
        deliver(...delivery) {
          sending = sending
            .then(async () => {
              if (!signal.aborted && Date.now() < deadline)
                await call("codemode.deliver", { id, delivery }, signal, binding)
            })
            .catch((error) => stop.abort(error))
        },
      }
    },
    async close() {
      stop.abort()
      if (!started) return
      // Use a fresh signal even on explicit cancellation. A lost close is covered by the Node lease.
      await call("codemode.close", { id }, AbortSignal.timeout(5_000), binding).catch(() => {})
    },
  }
}
