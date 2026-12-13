import {
  type ReportStage,
  type ThreeProjectStage,
  ThreeProjectWorkerError,
  type WorkerDetails,
} from "@narumitw/sumire-three-projects/worker"
import { type Logger, type SpanAttributes, setSpanError, withLogSpan } from "../logging.js"

type Outcome = "completed" | "cancelled" | "error"
type Stage = ThreeProjectStage | "admission"

// Copy only the facts projected by the host, never errors, page data or stdout.
function attributes(stage: Stage, details: WorkerDetails): SpanAttributes {
  const fields: SpanAttributes = { "three.stage": stage, "three.step": details.step }
  if (details.viewport) fields["three.viewport"] = details.viewport
  if (details.protocol) fields["three.protocol"] = details.protocol
  if (details.budgetMs !== undefined) fields["three.budget_ms"] = details.budgetMs
  if (details.remainingMs !== undefined) fields["three.remaining_ms"] = details.remainingMs
  if (details.requests !== undefined) fields["three.requests"] = details.requests
  if (details.pending !== undefined) fields["three.pending"] = details.pending
  if (details.failed !== undefined) fields["three.failed"] = details.failed
  if (details.webgl !== undefined) fields["three.webgl"] = details.webgl
  if (details.visible !== undefined) fields["three.visible"] = details.visible
  if (details.paused !== undefined) fields["three.paused"] = details.paused
  if (details.assetKind) fields["three.asset_kind"] = details.assetKind
  if (details.assetReason) fields["three.asset_reason"] = details.assetReason
  if (details.reason) fields["three.reason"] = details.reason
  if (details.code && details.reason !== "cancelled") fields["error.code"] = details.code
  return fields
}

function elapsed(started: number) {
  return Math.round(performance.now() - started)
}

export async function traceProjectWorker<T>(
  logger: Logger,
  callId: string,
  signal: AbortSignal,
  run: (report: ReportStage) => Promise<T>,
): Promise<T> {
  const started = performance.now()
  let first: SpanAttributes | undefined
  let last: SpanAttributes = {}
  let finish: ((failure?: WorkerDetails) => void) | undefined
  let timers: NodeJS.Timeout[] = []
  let cleanupMs = 0
  let cleanup = "not_started"
  let closed = false

  function log(event: string, fields: SpanAttributes) {
    try {
      const entry = { ...fields, "pi.tool_call_id": callId, "event.name": `three.worker.${event}` }
      if (fields["operation.outcome"] === "error") logger.warn("Three.js worker failed", entry)
      else logger.info("Three.js worker progress", entry)
    } catch {
      // Optional diagnostics cannot change the worker result or prevent teardown.
    }
  }

  function stopWaiting() {
    for (const timer of timers) clearTimeout(timer)
    timers = []
  }

  function report(stage: Stage, details: WorkerDetails = { step: stage }) {
    if (closed) return
    if (details.code) {
      finish?.(details)
      return
    }
    finish?.()
    const entered = performance.now()
    const fields = attributes(stage, details)
    last = fields
    log("stage.start", fields)
    const isCleanup = details.step.endsWith("_close")
    const current = (): SpanAttributes => {
      const duration = elapsed(entered)
      const result: SpanAttributes = { ...fields, "three.duration_ms": duration }
      if (details.remainingMs !== undefined) {
        result["three.remaining_ms"] = Math.max(0, details.remainingMs - duration)
      }
      return result
    }
    if (!signal.aborted) {
      timers = [15_000, 45_000].map((ms) => setTimeout(() => log("wait", current()), ms).unref())
    }
    const done = new Promise<{ end: SpanAttributes; error?: ThreeProjectWorkerError }>(
      (resolve) => {
        finish = (failure) => {
          stopWaiting()
          finish = undefined
          const outcome: Outcome = !failure
            ? "completed"
            : failure.reason === "cancelled"
              ? "cancelled"
              : "error"
          const end: SpanAttributes = {
            ...current(),
            ...(failure && attributes(stage, failure)),
            "operation.outcome": outcome,
          }
          if (isCleanup) {
            cleanupMs += elapsed(entered)
            if (cleanup !== "error" && (cleanup !== "cancelled" || outcome === "error"))
              cleanup = outcome
          }
          if (failure && !first) {
            first = end
            log("failure", end)
          }
          log("stage", end)
          const error =
            outcome === "error" && failure?.code
              ? new ThreeProjectWorkerError(failure.code)
              : undefined
          resolve({ end, error })
        }
      },
    )
    try {
      const span = withLogSpan(
        logger,
        "three.worker.stage",
        { ...fields, "pi.tool_call_id": callId },
        async (span) => {
          const { end, error } = await done
          if (error) setSpanError(span, error)
          for (const [key, value] of Object.entries(end)) span.setAttribute(key, value)
        },
      )
      // Never await a hung exporter on the worker path.
      void span.catch(() => {})
    } catch {
      // Keep local stage and failure diagnostics when the exporter is unavailable.
    }
  }

  signal.addEventListener("abort", stopWaiting, { once: true })
  try {
    const result = await run(report)
    finish?.()
    return result
  } catch (error) {
    if (!first) {
      if (!finish) report("admission")
      finish?.({
        step: String(last["three.step"]),
        code: error instanceof ThreeProjectWorkerError ? error.code : "unavailable",
        reason: signal.aborted ? "cancelled" : "worker",
      })
    } else finish?.()
    throw error
  } finally {
    closed = true
    signal.removeEventListener("abort", stopWaiting)
    stopWaiting()
    log("summary", {
      "operation.outcome": "completed",
      ...(first ?? last),
      "three.last_step": last["three.step"] ?? "unknown",
      "three.duration_ms": elapsed(started),
      "three.cleanup_ms": cleanupMs,
      "three.cleanup_outcome": cleanup,
    })
  }
}
