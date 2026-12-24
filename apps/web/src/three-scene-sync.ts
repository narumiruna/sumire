import { type ThreeSceneSpec, threeSceneSpecSchema } from "@narumitw/sumire-contracts/three-scenes"

const pollInterval = 2_000

interface Release {
  url: string
  revision: number
}

interface Viewer {
  display(scene: ThreeSceneSpec, waiting: boolean): void
  setProject(project?: Release): void
  setInterrupted(interrupted: boolean): void
  setActive(active: boolean): void
  unavailable(): void
  failed(): void
  dispose(): void
}

export function publishedProject(value: unknown, hostname: string) {
  if (typeof value !== "string") return
  try {
    const url = new URL(value)
    const id = url.hostname.split(".")[0]
    if (!id || !/^[a-f0-9]{32}$/.test(id)) return
    // Only the canonical, isolated HTTPS root, never a path, credential or alternate port.
    if (value === `https://${id}.${hostname}/`) return value
  } catch {
    return
  }
}

function publishedRelease(url: unknown, revision: unknown): Release | undefined {
  const root = publishedProject(url, window.location.hostname)
  if (root && typeof revision === "number" && Number.isSafeInteger(revision) && revision > 0)
    return { url: root, revision }
}

function revisionNumber(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new Error("Invalid scene revision")
  return value
}

export function watchScene(path: string, viewer: Viewer) {
  const lifetime = new AbortController()
  let request: AbortController | undefined
  let timer: number | undefined
  let live = false
  let finished = false
  let displayed = 0
  let latest = 0
  let delay = pollInterval
  let away = false

  function pause() {
    window.clearTimeout(timer)
    timer = undefined
    request?.abort()
    request = undefined
    viewer.setActive(false)
    viewer.setProject()
  }

  function stop() {
    lifetime.abort()
    pause()
    viewer.dispose()
  }

  async function read(endpoint: "data" | "live", signal: AbortSignal) {
    const response = await fetch(`${path}/${endpoint}`, {
      mode: "same-origin",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal,
    })
    signal.throwIfAborted()
    if (response.status === 404 || response.status === 410) {
      stop()
      viewer.unavailable()
      return
    }
    if (!response.ok) throw new Error("Could not fetch scene")
    return response
  }

  async function sync(signal: AbortSignal) {
    let project: Release | undefined
    if (displayed) {
      const response = await read("live", signal)
      if (!response) return
      const state = await response.json()
      signal.throwIfAborted()
      const revision = revisionNumber(state.revision)
      if (revision < latest) throw new Error("Stale scene status")
      latest = revision
      project = publishedRelease(state.projectUrl, state.projectRevision)
      if (!project) viewer.setProject()
    }
    if (!displayed || displayed < latest) {
      const response = await read("data", signal)
      if (!response) return
      signal.throwIfAborted()
      if (response.headers.get("X-Sumire-Live") === "1") {
        live = true
        const header = response.headers.get("X-Sumire-Revision")
        const revision = revisionNumber(Number(header))
        if (header !== String(revision) || revision < latest) throw new Error("Stale scene data")
        // Use the release observed with this payload, even if a previous poll saw another.
        const version = response.headers.get("X-Sumire-Project-Revision")
        project =
          version === String(Number(version))
            ? publishedRelease(response.headers.get("X-Sumire-Project"), Number(version))
            : undefined
        latest = revision
      } else if (live) {
        throw new Error("Missing live scene headers")
      }
      const data = await response.json()
      signal.throwIfAborted()
      const scene = threeSceneSpecSchema.parse(data)
      viewer.setProject(project)
      viewer.display(scene, latest === 1 && scene.objects.length === 0)
      displayed = latest
    } else viewer.setProject(project)
    viewer.setInterrupted(false)
  }

  async function poll() {
    timer = undefined
    const current = new AbortController()
    request = current
    let deadline: number | undefined
    try {
      let signal = current.signal
      if (typeof AbortSignal.any === "function") {
        signal = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
      } else {
        deadline = window.setTimeout(() => current.abort(), 10_000)
      }
      await sync(signal)
      if (request !== current) return
      delay = pollInterval
    } catch {
      if (request !== current) return
      if (live) {
        viewer.setProject()
        viewer.setInterrupted(true)
        delay = Math.min(30_000, delay * 2)
      } else viewer.failed()
    } finally {
      window.clearTimeout(deadline)
    }
    // A static scene is a one-shot load, including after a page cache restore.
    request = undefined
    finished = !live
    if (live) timer = window.setTimeout(poll, delay)
  }

  function resume() {
    if (away || document.hidden) return
    viewer.setActive(true)
    if (!finished && !request && timer === undefined) void poll()
  }

  const options = { signal: lifetime.signal }
  document.addEventListener(
    "visibilitychange",
    () => (document.hidden ? pause() : resume()),
    options,
  )
  window.addEventListener(
    "pagehide",
    (event) => {
      away = true
      if (event.persisted) pause()
      else stop()
    },
    options,
  )
  window.addEventListener(
    "pageshow",
    (event) => {
      if (!event.persisted) return
      away = false
      resume()
    },
    options,
  )
  resume()
}
