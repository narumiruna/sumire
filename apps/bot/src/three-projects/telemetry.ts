import {
  type ThreeProjectStage,
  ThreeProjectWorkerError,
} from "@narumitw/sumire-three-projects/worker"
import { type Logger, setSpanError, withLogSpan } from "../logging.js"

type Outcome = "completed" | "cancelled" | ThreeProjectWorkerError

// Each synchronous transition closes the previous span, even when the guest
// times out without a final marker. Never forward the guest's output or errors.
export async function traceProjectWorker<T>(
  logger: Logger,
  callId: string,
  signal: AbortSignal,
  run: (report: (stage: ThreeProjectStage) => void) => Promise<T>,
): Promise<T> {
  const spans: Promise<void>[] = []
  let finish: ((outcome: Outcome) => void) | undefined
  function start(stage: ThreeProjectStage | "admission") {
    finish?.("completed")
    const attributes = { "pi.tool_call_id": callId, "three.stage": stage }
    const started = performance.now()
    const end = new Promise<Outcome>((resolve) => {
      finish = resolve
    })
    const span = withLogSpan(logger, "three.worker.stage", attributes, async (span) => {
      const outcome = await end
      const details = {
        ...attributes,
        "event.name": "three.worker.stage",
        "three.duration_ms": Math.round(performance.now() - started),
      }
      if (outcome instanceof ThreeProjectWorkerError) {
        setSpanError(span, outcome)
        logger.warn("Three.js worker stage failed", {
          ...details,
          "operation.outcome": "error",
          error: outcome,
        })
      } else {
        span.setAttribute("operation.outcome", outcome)
        logger.info("Three.js worker stage ended", { ...details, "operation.outcome": outcome })
      }
    })
    spans.push(span.catch(() => {}))
  }

  try {
    const result = await run(start)
    finish?.("completed")
    return result
  } catch (error) {
    if (!finish) start("admission")
    const code = error instanceof ThreeProjectWorkerError ? error.code : "unavailable"
    finish?.(signal.aborted ? "cancelled" : new ThreeProjectWorkerError(code))
    throw error
  } finally {
    await Promise.all(spans)
  }
}
