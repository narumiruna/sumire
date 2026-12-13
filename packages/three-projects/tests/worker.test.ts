import type { Writable } from "node:stream"
import { afterEach, expect, it, vi } from "vitest"
import { threeProjectLimits } from "../src/types.js"
import { type ThreeProjectStage, ThreeProjectWorker } from "../src/worker.js"

const guest = vi.hoisted(() => ({
  exec: vi.fn<
    (
      _command: string[],
      options: { stdout: Writable; signal: AbortSignal },
    ) => Promise<{ ok: false; exitCode: number }>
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
  },
}))

const files = [{ path: "index.html", bytes: Buffer.from("<html>") }]

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it("reports only ordered, complete render stages, even across chunk boundaries", async () => {
  const stages: ThreeProjectStage[] = []
  guest.exec.mockImplementationOnce(async (_, { stdout }) => {
    stdout.write("brow")
    stdout.write("ser\ndesktop_load\ndesktop_frame\ndesktop_idle\ndesktop_cap")
    stdout.write("ture\nmobile_load\nmobile_frame\nmobile_idle\nmobile_capture\n")
    return { ok: false, exitCode: 14 }
  })
  const worker = new ThreeProjectWorker()
  await expect(
    worker.preview(files, new AbortController().signal, (stage) => {
      stages.push(stage)
      if (stage === "desktop_frame") throw new Error("Broken observer")
    }),
  ).rejects.toMatchObject({ code: "timeout" })
  expect(stages).toEqual([
    "render_vm",
    "render_start",
    "browser",
    "desktop_load",
    "desktop_frame",
    "desktop_idle",
    "desktop_capture",
    "mobile_load",
    "mobile_frame",
    "mobile_idle",
    "mobile_capture",
  ])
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
  await expect(nested).resolves.toMatchObject({ code: "unavailable" })
  expect(guest.exec).toHaveBeenCalledOnce()
})

it("drops malformed guest diagnostics without changing asset failure or buffering output", async () => {
  guest.exec.mockImplementationOnce(async (_, { stdout }) => {
    stdout.write("browser\nmobile_capture\nprivate text\n")
    stdout.write(Buffer.alloc(64 * 1024))
    stdout.write("desktop_load\n")
    return { ok: false, exitCode: 12 }
  })
  const stages: ThreeProjectStage[] = []
  await expect(
    new ThreeProjectWorker().preview(files, new AbortController().signal, (stage) =>
      stages.push(stage),
    ),
  ).rejects.toMatchObject({ code: "asset" })
  expect(stages).toEqual(["render_vm", "render_start", "browser"])
})

it.each(["timeout", "cancel"] as const)(
  "retains the last stage and closes the VM once on %s",
  async (reason) => {
    const caller = new AbortController()
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal)
    guest.exec.mockImplementationOnce(async (_, { stdout, signal }) => {
      stdout.write("browser\ndesktop_load\ndesktop_frame\n")
      if (reason === "timeout") deadline.abort()
      else caller.abort(new Error("Caller cancelled"))
      signal.throwIfAborted()
      throw new Error("Expected abort")
    })
    const stages: ThreeProjectStage[] = []
    const preview = new ThreeProjectWorker().preview(files, caller.signal, (stage) =>
      stages.push(stage),
    )
    if (reason === "timeout") await expect(preview).rejects.toMatchObject({ code: "timeout" })
    else await expect(preview).rejects.toThrow("Caller cancelled")
    expect(timeout).toHaveBeenCalledWith(threeProjectLimits.previewMs)
    expect(stages.at(-1)).toBe("desktop_frame")
    expect(guest.close).toHaveBeenCalledOnce()
  },
)
