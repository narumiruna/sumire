import { Writable } from "node:stream"

export type WorkerCode =
  "source" | "build" | "preview" | "asset" | "network" | "timeout" | "limit" | "unavailable"

type Viewport = "desktop" | "mobile"
export type ThreeProjectStage =
  | "source"
  | "build_native"
  | "render_native"
  | "build_vm"
  | "build"
  | "artifact"
  | "render_vm"
  | "render_start"
  | "browser"
  | `${Viewport}_${"load" | "frame" | "idle" | "capture" | "context_close"}`
  | "browser_close"
  | "images"
  | "build_vm_close"
  | "render_vm_close"

const assetKinds = ["image", "model", "script", "style", "font", "other"] as const
const assetReasons = [
  "not_in_manifest",
  "request_failed",
  "http_error",
  "policy_blocked",
  "unknown",
] as const
const failures = {
  page: "preview",
  asset: "asset",
  network: "network",
  limit: "limit",
  page_timeout: "timeout",
  step_timeout: "timeout",
  launch: "unavailable",
  cleanup: "unavailable",
} as const

interface Sample {
  requests?: number
  pending?: number
  failed?: number
  webgl?: boolean
  visible?: boolean
  paused?: boolean
  assetKind?: (typeof assetKinds)[number]
  assetReason?: (typeof assetReasons)[number]
}

export interface WorkerDetails extends Sample {
  step: string
  viewport?: Viewport
  budgetMs?: number
  remainingMs?: number
  protocol?: "invalid" | "missing" | "v2"
  code?: WorkerCode
  reason?:
    | keyof typeof failures
    | "cancelled"
    | "host_timeout"
    | "vm_interrupted"
    | "native_interrupted"
    | "worker"
}

export type ReportStage = (stage: ThreeProjectStage, details?: WorkerDetails) => void

export class ThreeProjectWorkerError extends Error {
  static busy() {
    const error = new ThreeProjectWorkerError("unavailable")
    error.busy = true
    return error
  }

  busy = false

  constructor(
    readonly code: WorkerCode,
    readonly assetKind?: Sample["assetKind"],
    readonly assetReason?: Sample["assetReason"],
  ) {
    super(`Three.js project worker: ${code}`)
    this.name = "ThreeProjectWorkerError"
  }
}

// The host owns both the clock and stage names. Notify after taking the input
// snapshot and acquiring the exclusive slot, never from guest-supplied code.
export class WorkerProgress {
  private deadline = 0
  private stage: ThreeProjectStage = "source"
  private details: WorkerDetails = { step: "source" }
  private failed = false
  first?: ThreeProjectWorkerError
  protocol?: WorkerDetails["protocol"]

  readonly interruption: "native_interrupted" | "vm_interrupted"

  constructor(
    private readonly report?: ReportStage,
    backend: "qemu" | "native" = "qemu",
  ) {
    this.interruption = backend === "native" ? "native_interrupted" : "vm_interrupted"
  }

  phase(ms: number) {
    this.deadline = performance.now() + ms
  }

  private emit() {
    const { stage, report } = this
    if (!report) return
    const details = {
      ...this.details,
      protocol: this.protocol,
      remainingMs: Math.max(0, Math.round(this.deadline - performance.now())),
    }
    void Promise.resolve()
      .then(() => report(stage, details))
      .catch(() => {})
  }

  start(stage: ThreeProjectStage, details: WorkerDetails = { step: stage }) {
    this.stage = stage
    this.details = details
    this.failed = false
    this.emit()
  }

  fail(error: unknown, reason?: WorkerDetails["reason"], sample?: Sample) {
    if (this.failed) return
    this.failed = true
    const known = error instanceof ThreeProjectWorkerError
    const fault = known ? error : new ThreeProjectWorkerError("unavailable")
    this.first ??= fault
    this.details = {
      ...this.details,
      ...sample,
      code: fault.code,
      reason: reason ?? (known ? "worker" : this.interruption),
    }
    this.emit()
  }
}

interface Marker extends WorkerDetails {
  stage: ThreeProjectStage
  token: string
}

function view(viewport: Viewport): Marker[] {
  const step = (
    group: "load" | "frame" | "idle" | "capture" | "context_close",
    step: string,
    budgetMs?: number,
  ): Marker => ({
    stage: `${viewport}_${group}`,
    token: `${viewport}_${step}`,
    viewport,
    step,
    budgetMs,
  })
  return [
    step("load", "context"),
    step("load", "navigate", 35_000),
    step("frame", "webgl", 120_000),
    step("frame", "draw", 120_000),
    step("idle", "resources", 20_000),
    step("frame", "settle", 120_000),
    step("idle", "state", 10_000),
    step("idle", "pause", 10_000),
    step("capture", "capture", 35_000),
    step("capture", "verify", 10_000),
    step("context_close", "context_close"),
  ]
}

const markers: Marker[] = [
  { token: "v2", step: "launch", stage: "browser", budgetMs: 40_000 },
  ...view("desktop"),
  ...view("mobile"),
  { token: "browser_close", step: "browser_close", stage: "browser_close" },
]

function parseSample(fields: string[]): Sample | undefined {
  if (!fields.length) return {}
  const [total, open, errors, ready, kind, reason] = fields
  if (fields.length !== 4 && fields.length !== 6) return
  if (!fields.slice(0, 3).every((value) => /^(?:0|[1-9]\d{0,5})$/u.test(value))) return
  const sample: Sample = { requests: Number(total), pending: Number(open), failed: Number(errors) }
  if (Number(open) + Number(errors) > Number(total)) return
  if (!["-", "w", "v", "p"].includes(ready ?? "")) return
  if (ready !== "-") sample.webgl = true
  if (ready === "v" || ready === "p") sample.visible = true
  if (ready === "p") sample.paused = true
  if (kind) {
    sample.assetKind = assetKinds.find((value) => value === kind)
    sample.assetReason = assetReasons.find((value) => value === reason)
    if (!sample.assetKind || !sample.assetReason) return
  }
  return sample
}

// Bounded ASCII lines. On a fault only teardown transitions are legal. Never
// resynchronize after a malformed, oversized, repeated or reordered marker.
export function renderProgress(progress: WorkerProgress, signal: AbortSignal) {
  progress.protocol = "missing"
  let next = 0
  let current: Marker | undefined
  let sharedUntil = 0
  let failed = false
  let line = ""
  let stopped = false
  function accept(value: string) {
    const [token, ...fields] = value.split(" ")
    if (!token || fields.includes("")) return false
    const sample = parseSample(fields)
    if (!sample) return false
    if (token.startsWith("!")) {
      const reason = token.slice(1) as keyof typeof failures
      if (!current || failed || !Object.hasOwn(failures, reason)) return false
      if (Boolean(current.viewport) !== Boolean(fields.length)) return false
      if ((reason === "asset" || reason === "network") && !current.viewport) return false
      if (reason === "launch" && current.step !== "launch") return false
      if (reason === "cleanup" && !current.step.endsWith("_close")) return false
      progress.fail(
        new ThreeProjectWorkerError(failures[reason], sample.assetKind, sample.assetReason),
        reason,
        sample,
      )
      failed = true
      return true
    }
    if (progress.first) {
      // The context may not have been created, or its close may itself fail.
      if (token === "browser_close" && current?.step !== "browser_close") next = markers.length - 1
      else if (
        current?.viewport &&
        token === `${current.viewport}_context_close` &&
        current.step !== "context_close"
      ) {
        next = markers.findIndex((marker) => marker.token === token)
      } else return false
    }
    const marker = markers[next]
    if (!marker || marker.token !== token || Boolean(marker.viewport) !== Boolean(fields.length))
      return false
    const { stage, step, viewport } = marker
    let budgetMs = marker.budgetMs
    // Both the first visible draw and the settled frame use the WebGL deadline.
    if (budgetMs && step === "webgl") {
      sharedUntil = performance.now() + budgetMs
    } else if (budgetMs && (step === "draw" || step === "settle")) {
      budgetMs = Math.max(0, Math.min(budgetMs, Math.round(sharedUntil - performance.now())))
    }
    progress.protocol = "v2"
    progress.start(stage, { step, budgetMs, viewport, ...sample })
    current = marker
    next++
    failed = false
    return true
  }
  const stdout = new Writable({
    write(chunk: Buffer, _encoding, done) {
      for (const byte of chunk) {
        if (stopped || signal.aborted) break
        if (byte === 10 && accept(line)) line = ""
        else if (byte >= 32 && byte <= 126 && line.length < 96) line += String.fromCharCode(byte)
        else {
          progress.protocol = "invalid"
          stopped = true
        }
      }
      done()
    },
  })
  return {
    stdout,
    finish() {
      stopped = true
      if (progress.protocol === "v2" && (line || next !== markers.length))
        progress.protocol = "missing"
    },
  }
}
