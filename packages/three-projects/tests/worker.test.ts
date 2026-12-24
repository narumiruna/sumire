import { Readable, type Writable } from "node:stream"
import { afterEach, expect, it, vi } from "vitest"
import { threeProjectLimits } from "../src/types.js"
import {
  projectSource,
  type ThreeProjectStage,
  ThreeProjectWorker,
  type WorkerDetails,
} from "../src/worker.js"

const guest = vi.hoisted(() => ({
  exec: vi.fn<
    (
      _command: string[],
      options: { stdout: Writable; signal: AbortSignal },
    ) => Promise<{ ok: boolean; exitCode: number }>
  >(),
  close: vi.fn(async () => {}),
}))

vi.mock("@earendil-works/gondolin", () => ({
  ReadonlyProvider: class {},
  RealFSProvider: class {},
  VM: class {
    async start() {}
    exec = guest.exec
    close = guest.close
    fs = {
      async readFileStream(path: string) {
        if (path.endsWith("browser-version")) return Readable.from([Buffer.from("1.2.3.4")])
        const view = path.endsWith("desktop.png")
          ? threeProjectLimits.desktop
          : threeProjectLimits.mobile
        const png = Buffer.alloc(33)
        png.writeBigUInt64BE(0x89504e470d0a1a0an)
        png.writeUInt32BE(13, 8)
        png.write("IHDR", 12)
        png.writeUInt32BE(view.width, 16)
        png.writeUInt32BE(view.height, 20)
        return Readable.from([png])
      },
    }
  },
}))

const files = [{ path: "index.html", bytes: Buffer.from("<html>") }]
const start =
  "v2\ndesktop_context 0 0 0 -\ndesktop_navigate 0 0 0 -\ndesktop_webgl 1 1 0 -\ndesktop_draw 3 1 0 w\n"
const end =
  "desktop_resources 3 0 0 v\ndesktop_settle 3 0 0 v\ndesktop_state 3 0 0 v\ndesktop_pause 3 0 0 v\ndesktop_capture 3 0 0 p\ndesktop_verify 3 0 0 p\ndesktop_context_close 3 0 0 p\n"

function trace() {
  const events: (WorkerDetails & { stage: ThreeProjectStage })[] = []
  const report = (stage: ThreeProjectStage, details?: WorkerDetails) => {
    if (details) events.push({ ...details, stage })
    if (stage === "desktop_frame") throw new Error("Broken observer")
  }
  return { events, report }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it("captures only bounded UTF-8 entry and module sources, never assets", () => {
  const code = { path: "src/shaders/test.frag", bytes: Buffer.from("光") }
  expect(
    projectSource("demo", [
      ...files,
      code,
      { path: "public/image.svg", bytes: Buffer.from("asset") },
      { path: "src/mesh.glb", bytes: Buffer.from([0xff]) },
    ]),
  ).toEqual({
    projectPath: "demo",
    files: [
      { path: "index.html", content: "<html>" },
      { path: code.path, content: "光" },
    ],
  })
  for (const bytes of [Buffer.alloc(1024 * 1024, 65), Buffer.from([0xff]), Buffer.from([0])])
    expect(projectSource("demo", [...files, { ...code, bytes }])).toBeUndefined()
})

it("accepts split markers for both views and returns images after ordered cleanup", async () => {
  const { events, report } = trace()
  guest.exec.mockImplementationOnce(async (_, { stdout }) => {
    const desktop = start + end
    const mobile = desktop.slice(3).replaceAll("desktop", "mobile")
    for (const char of `${desktop}${mobile}browser_close\n`) stdout.write(char)
    return { ok: true, exitCode: 0 }
  })
  await expect(
    new ThreeProjectWorker().preview(files, new AbortController().signal, report),
  ).resolves.toMatchObject({ browserVersion: "1.2.3.4" })
  const steps = [
    "context",
    "navigate",
    "webgl",
    "draw",
    "resources",
    "settle",
    "state",
    "pause",
    "capture",
    "verify",
    "context_close",
  ]
  expect(events.map(({ step }) => step)).toEqual([
    "render_vm",
    "render_start",
    "launch",
    ...steps,
    ...steps,
    "browser_close",
    "images",
    "render_vm_close",
  ])
  expect(events.find(({ step }) => step === "draw")).toMatchObject({
    stage: "desktop_frame",
    budgetMs: expect.any(Number),
    remainingMs: expect.any(Number),
    viewport: "desktop",
    webgl: true,
    requests: 3,
    pending: 1,
  })
  expect(events.find(({ step }) => step === "webgl")).not.toHaveProperty("visible")
  expect(events.find(({ stage }) => stage === "mobile_capture")).toMatchObject({
    paused: true,
    visible: true,
    protocol: "v2",
  })
  expect(guest.close).toHaveBeenCalledOnce()
})

it("acquires the exclusive worker slot before notifying observers", async () => {
  guest.exec.mockResolvedValue({ ok: false, exitCode: 14 })
  const worker = new ThreeProjectWorker()
  const signal = new AbortController().signal
  let nested: Promise<unknown> | undefined
  await expect(
    worker.preview(files, signal, (stage) => {
      if (stage === "render_vm")
        nested = worker.preview(files, signal).catch((error: unknown) => error)
    }),
  ).rejects.toMatchObject({ code: "timeout" })
  await expect(nested).resolves.toMatchObject({ code: "unavailable", busy: true })
  expect(guest.exec).toHaveBeenCalledOnce()
})

it.each([
  "v2",
  "mobile_capture 0 0 0 -",
  "desktop_context 1 2 0 -",
  "desktop_context 1000000 0 0 -",
  "desktop_context 1 0 1 - private text",
  "!private",
  "x".repeat(97),
])("drops the entire stream after invalid marker %s", async (bad) => {
  const { events, report } = trace()
  guest.exec.mockImplementationOnce(async (_, { stdout }) => {
    stdout.write(`v2\n${bad}\ndesktop_context 0 0 0 -\n`)
    stdout.write(Buffer.alloc(64 * 1024))
    return { ok: false, exitCode: 12 }
  })
  await expect(
    new ThreeProjectWorker().preview(files, new AbortController().signal, report),
  ).rejects.toMatchObject({ code: "asset" })
  expect(events.map(({ step }) => step)).toEqual([
    "render_vm",
    "render_start",
    "launch",
    "launch",
    "render_vm_close",
  ])
  expect(events[3]).toMatchObject({ code: "asset", protocol: "invalid" })
  expect(JSON.stringify(events)).not.toContain("private")
})

it("retains a pre-cleanup guest error through guest teardown and VM close failures", async () => {
  const { events, report } = trace()
  guest.exec.mockImplementationOnce(async (_, { stdout }) => {
    stdout.write(start)
    stdout.write(
      "!asset 3 0 1 w model not_in_manifest\ndesktop_context_close 3 0 1 w model not_in_manifest\n",
    )
    stdout.write("!step_timeout 3 0 1 w model not_in_manifest\nbrowser_close\n!cleanup\n")
    return { ok: false, exitCode: 15 }
  })
  guest.close.mockRejectedValueOnce(new Error("private close failure"))
  await expect(
    new ThreeProjectWorker().preview(files, new AbortController().signal, report),
  ).rejects.toMatchObject({ code: "asset", assetKind: "model", assetReason: "not_in_manifest" })
  expect(events.filter(({ code }) => code)).toMatchObject([
    { step: "draw", code: "asset", failed: 1, assetKind: "model", assetReason: "not_in_manifest" },
    { step: "context_close", code: "timeout", reason: "step_timeout" },
    { step: "browser_close", reason: "cleanup" },
    { step: "render_vm_close", reason: "cleanup" },
  ])
  expect(guest.close).toHaveBeenCalledOnce()
})

it("reports VM interruption and incomplete diagnostics without inventing the next step", async () => {
  const { events, report } = trace()
  guest.exec.mockImplementationOnce(async (_, { stdout }) => {
    stdout.write(`${start}desktop_res`)
    throw new Error("private vm details")
  })
  await expect(
    new ThreeProjectWorker().preview(files, new AbortController().signal, report),
  ).rejects.toMatchObject({ code: "unavailable" })
  expect(events.slice(-2)).toMatchObject([
    { step: "draw", protocol: "missing", reason: "vm_interrupted" },
    { step: "render_vm_close" },
  ])
  expect(JSON.stringify(events)).not.toContain("private")
})

it.each(["timeout", "cancel"] as const)(
  "records %s before closing the VM once and ignores late guest markers",
  async (reason) => {
    const caller = new AbortController()
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal)
    guest.exec.mockImplementationOnce(async (_, { stdout, signal }) => {
      stdout.write(start)
      if (reason === "timeout") deadline.abort()
      else caller.abort(new Error("Caller cancelled"))
      stdout.write(end)
      signal.throwIfAborted()
      throw new Error("Expected abort")
    })
    const { events, report } = trace()
    const preview = new ThreeProjectWorker().preview(files, caller.signal, report)
    if (reason === "timeout") await expect(preview).rejects.toMatchObject({ code: "timeout" })
    else await expect(preview).rejects.toThrow("Caller cancelled")
    expect(timeout).toHaveBeenCalledWith(threeProjectLimits.previewMs)
    expect(events.slice(-2)).toMatchObject([
      { step: "draw", reason: reason === "timeout" ? "host_timeout" : "cancelled" },
      { step: "render_vm_close" },
    ])
    expect(guest.close).toHaveBeenCalledOnce()
  },
)
