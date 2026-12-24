import { afterEach, expect, it, vi } from "vitest"
import { watchScene } from "./three-scene-sync.js"

const path = "/three/test"
const scene = {
  title: "Base",
  description: "",
  camera: { position: [6, 5, 9], target: [0, 1, 0] },
  background: "#839daf",
  objects: [],
}
const data = (revision: number | string, body: unknown = scene) =>
  Response.json(body, { headers: { "X-Sumire-Live": "1", "X-Sumire-Revision": String(revision) } })
const status = (revision: number) => Response.json({ revision, projectRevision: 1 })
const withdrawn = () => new Response(null, { status: 404 })

async function start(initial = data(1)) {
  vi.useFakeTimers()
  const page = Object.assign(new EventTarget(), { hidden: false })
  vi.stubGlobal("document", page)
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(initial)
  vi.stubGlobal("fetch", fetch)
  const view = {
    display: vi.fn(),
    setActive: vi.fn(),
    setProject: vi.fn(),
    setInterrupted: vi.fn(),
    dispose: vi.fn(),
    unavailable: vi.fn(),
    failed: vi.fn(),
  }
  watchScene(path, view)
  await vi.advanceTimersByTimeAsync(0)
  const hide = (hidden: boolean) => {
    page.hidden = hidden
    page.dispatchEvent(new Event("visibilitychange"))
  }
  return { view, fetch, hide }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it("does not opt a fixed scene into polling, including after tab suspension", async () => {
  const { view, fetch, hide } = await start(Response.json(scene))
  hide(true)
  hide(false)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(view.display).toHaveBeenCalledExactlyOnceWith(scene, false)
})

it("backs off on bad updates, never regresses below an observed revision, then catches up", async () => {
  const { view, fetch } = await start()
  expect(view.display).toHaveBeenCalledExactlyOnceWith(scene, true)
  fetch
    .mockResolvedValueOnce(status(3))
    .mockResolvedValueOnce(data(2))
    .mockResolvedValueOnce(status(2))
    .mockResolvedValueOnce(status(3))
    .mockResolvedValueOnce(data(3, { ...scene, script: "no" }))
    .mockResolvedValueOnce(status(3))
    .mockResolvedValueOnce(data(4, { ...scene, title: "Latest" }))
    .mockResolvedValueOnce(status(4))
  await vi.advanceTimersByTimeAsync(2_000)
  expect(view.setInterrupted).toHaveBeenLastCalledWith(true)
  expect(view.display).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(3_999)
  expect(fetch).toHaveBeenCalledTimes(3)
  await vi.advanceTimersByTimeAsync(1)
  expect(fetch).toHaveBeenCalledTimes(4)
  await vi.advanceTimersByTimeAsync(8_000)
  expect(view.display).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(16_000)
  expect(view.display).toHaveBeenLastCalledWith({ ...scene, title: "Latest" }, false)
  expect(view.setInterrupted).toHaveBeenLastCalledWith(false)
  expect(view.setProject).toHaveBeenLastCalledWith(undefined)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(view.setProject).toHaveBeenLastCalledWith(1)
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    `${path}/data`,
    `${path}/live`,
    `${path}/data`,
    `${path}/live`,
    `${path}/live`,
    `${path}/data`,
    `${path}/live`,
    `${path}/data`,
    `${path}/live`,
  ])
  for (const [, options] of fetch.mock.calls) {
    expect(options).toMatchObject({
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      redirect: "error",
      mode: "same-origin",
    })
  }
})

it("follows project revisions, withdrawal and recovery without reloading the drawing", async () => {
  const first = data(1)
  first.headers.set("X-Sumire-Project-Revision", "1")
  const { view, fetch } = await start(first)
  expect(view.setProject).toHaveBeenLastCalledWith(1)
  expect(view.display).toHaveBeenCalledExactlyOnceWith(scene, true)
  fetch
    .mockResolvedValueOnce(Response.json({ revision: 1, projectRevision: 2 }))
    .mockResolvedValueOnce(Response.json({ revision: 1 }))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({ revision: 1, projectRevision: 3 }))
    .mockResolvedValueOnce(new Response(null, { status: 410 }))
  await vi.advanceTimersByTimeAsync(2_000)
  expect(view.setProject).toHaveBeenLastCalledWith(2)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(view.setProject).toHaveBeenLastCalledWith(undefined)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(view.setInterrupted).toHaveBeenLastCalledWith(true)
  await vi.advanceTimersByTimeAsync(4_000)
  expect(view.setInterrupted).toHaveBeenLastCalledWith(false)
  expect(view.setProject).toHaveBeenLastCalledWith(3)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(view.setProject.mock.lastCall?.[0]).toBeUndefined()
  expect(view.unavailable).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledTimes(6)
  expect(view.display).toHaveBeenCalledTimes(1)
})

it("ignores invalid project revisions in live status and data headers", async () => {
  const { view, fetch } = await start()
  for (const projectRevision of [
    0,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    "2",
    "https://other.example/",
  ]) {
    fetch.mockResolvedValueOnce(Response.json({ revision: 1, projectRevision }))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(view.setProject).toHaveBeenLastCalledWith(undefined)
  }
  let revision = 1
  for (const value of ["0", "-1", "2.5", "02", "2e0", "9007199254740992", "1/other.html"]) {
    const next = data(++revision)
    next.headers.set("X-Sumire-Project-Revision", value)
    fetch.mockResolvedValueOnce(status(revision)).mockResolvedValueOnce(next)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(view.setProject).toHaveBeenLastCalledWith(undefined)
    expect(view.setInterrupted).toHaveBeenLastCalledWith(false)
  }
  expect(view.display).toHaveBeenCalledTimes(revision)
})

it("rejects invalid status and data revisions, including a missing live header", async () => {
  const { view, fetch } = await start()
  for (const revision of [0, 1.5, "2", Number.MAX_SAFE_INTEGER + 1]) {
    fetch.mockResolvedValueOnce(Response.json({ revision }))
    await vi.advanceTimersToNextTimerAsync()
  }
  expect(fetch).toHaveBeenCalledTimes(5)
  for (const response of [data("2e0"), data(0), Response.json(scene)]) {
    fetch.mockResolvedValueOnce(status(2)).mockResolvedValueOnce(response)
    await vi.advanceTimersToNextTimerAsync()
    expect(view.setInterrupted).toHaveBeenLastCalledWith(true)
  }
  expect(view.display).toHaveBeenCalledTimes(1)
  expect(view.setProject).not.toHaveBeenCalledWith(expect.any(Number))
})

it("cancels a pending body on hide, then ignores it even after a newer request confirms withdrawal", async () => {
  const { view, fetch, hide } = await start()
  let resolveBody!: (scene: unknown) => void
  const pending = data(2)
  pending.json = () =>
    new Promise((resolve) => {
      resolveBody = resolve
    })
  fetch
    .mockResolvedValueOnce(status(2))
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce(withdrawn())
  await vi.advanceTimersByTimeAsync(9_000)
  expect(fetch).toHaveBeenCalledTimes(3)
  const signal = fetch.mock.calls[2]?.[1]?.signal
  expect(signal?.aborted).toBe(false)
  hide(true)
  expect(signal?.aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(fetch).toHaveBeenCalledTimes(3)
  hide(false)
  await vi.advanceTimersByTimeAsync(0)
  expect(view.unavailable).toHaveBeenCalledOnce()
  resolveBody(scene)
  hide(true)
  hide(false)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(view.dispose).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledTimes(4)
  expect(view.display).toHaveBeenCalledTimes(1)
  expect(view.setProject).not.toHaveBeenCalledWith(expect.any(Number))
})

it("times out a hung poll, retains the scene and retries without overlapping requests", async () => {
  const { view, fetch } = await start()
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), ms)
    return controller.signal
  })
  fetch
    .mockImplementationOnce(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(options.signal?.reason))
        }),
    )
    .mockResolvedValueOnce(status(1))
  await vi.advanceTimersByTimeAsync(12_000)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(view.setInterrupted).toHaveBeenLastCalledWith(true)
  expect(view.unavailable).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(4_000)
  expect(view.setInterrupted).toHaveBeenLastCalledWith(false)
  expect(view.display).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledTimes(3)
})

it("stops when the scene is withdrawn between the status and data requests", async () => {
  const { view, fetch } = await start()
  fetch.mockResolvedValueOnce(status(2)).mockResolvedValueOnce(withdrawn())
  await vi.advanceTimersByTimeAsync(60_000)
  expect(view.unavailable).toHaveBeenCalledOnce()
  expect(view.dispose).toHaveBeenCalledOnce()
  expect(view.display).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledTimes(3)
})
