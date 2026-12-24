import type { ServerResponse } from "node:http"
import {
  type ThreeSceneAdminRow,
  type ThreeSceneList,
  threeSceneIdSchema,
  threeSceneUrl,
} from "@narumitw/sumire-contracts/three-scenes"
import type { Logger } from "../logging.js"
import { type SceneStore, SceneStoreError, type SceneSummary } from "../scenes/store.js"
import type { ThreeProjectStore } from "../three-projects/store.js"
import { AdminError, type AdminStore } from "./store.js"

export const isPublicThreeScenePath = (pathname: string) =>
  pathname === "/three" || pathname.startsWith("/three/")

export function setPublicThreeSceneHeaders(res: ServerResponse, projectDomain?: string) {
  res.setHeader("x-robots-tag", "noindex, nofollow, noarchive")
  res.setHeader(
    "content-security-policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" +
      (projectDomain ? `; frame-src https://*.${projectDomain}` : ""),
  )
}

// Aggregate transport outcomes across all canvases. A completed HTTP
// response is not evidence that a particular visitor displayed a frame.
export function canvasSyncStats(logger?: Logger) {
  let sent = 0
  let checks = 0
  let failures = 0
  let recoveries = 0
  let interrupted = false
  let timer: NodeJS.Timeout | undefined
  function flush() {
    clearTimeout(timer)
    timer = undefined
    if (!sent && !checks && !failures) return
    const fields = {
      "event.name": "three.canvas.sync",
      "three.data_sent": sent,
      "three.requests": checks,
      "three.failed": failures,
      "three.recoveries": recoveries,
    }
    try {
      logger?.[failures ? "warn" : "info"]("Live canvas HTTP summary", fields)
    } catch {
      // The public viewer does not depend on telemetry.
    }
    sent = checks = failures = recoveries = 0
  }
  return {
    flush,
    observe(res: ServerResponse, data: boolean) {
      if (!logger) return
      res.once("close", () => {
        if (res.statusCode === 404 || res.statusCode === 410) return
        if (!res.writableFinished || res.statusCode !== 200) {
          interrupted = true
          failures++
        } else {
          if (interrupted) recoveries++
          interrupted = false
          if (data) sent++
          else checks++
        }
        timer ??= setTimeout(flush, 60_000).unref()
      })
    },
  }
}

export function publicThreeScene(
  scenes: SceneStore | undefined,
  url: URL,
  projects?: Pick<ThreeProjectStore, "publicReleaseForCanvas">,
) {
  const route = /^\/three\/([^/]+)(\/data|\/live)?$/.exec(url.pathname)
  const id = threeSceneIdSchema.safeParse(route?.[1])
  if (!id.success || url.search) throw new AdminError(404, "Not found")
  const canvas = scenes?.publicCanvas(id.data)
  const endpoint = route?.[2]
  if (!endpoint && canvas) return { kind: "page" as const, live: true }
  const release = canvas && projects?.publicReleaseForCanvas(canvas.owner, id.data)
  if (endpoint === "/live") {
    if (!canvas) throw new AdminError(404, "Not found")
    return {
      kind: "live" as const,
      data: {
        revision: canvas.revision,
        projectUrl: release?.url,
        projectRevision: release?.revision,
      },
    }
  }
  const scene = scenes?.readPublicData(id.data)
  if (!scene) throw new AdminError(404, "Not found")
  if (endpoint === "/data") return { kind: "data" as const, ...scene, release }
  return { kind: "page" as const, live: false }
}

const project = (row: SceneSummary, origin: string): ThreeSceneAdminRow => ({
  ...row,
  url: threeSceneUrl(origin, row.id),
})

function adminOperation<T>(work: () => T): T {
  try {
    return work()
  } catch (error) {
    if (error instanceof SceneStoreError) {
      const status = error.code === "not_found" ? 404 : error.code === "conflict" ? 409 : 400
      throw new AdminError(status, error.message)
    }
    throw error
  }
}

export const isAdminThreeScenePath = (pathname: string) =>
  pathname === "/api/three-scenes" || pathname.startsWith("/api/three-scenes/")

export function listThreeScenes(
  scenes: SceneStore,
  origin: string,
  params: URLSearchParams,
): ThreeSceneList {
  for (const key of params.keys()) {
    if (!["q", "status", "cursor"].includes(key) || params.getAll(key).length !== 1)
      throw new AdminError(400, "Invalid scene list query")
  }
  const result = adminOperation(() => scenes.list(Object.fromEntries(params)))
  return { ...result, items: result.items.map((row) => project(row, origin)) }
}

export function threeSceneVisibilityId(pathname: string): string {
  const route = /^\/api\/three-scenes\/([^/]+)\/visibility$/.exec(pathname)
  const id = threeSceneIdSchema.safeParse(route?.[1])
  if (!id.success) throw new AdminError(404, "Not found")
  return id.data
}

export function setThreeSceneVisibility(
  scenes: SceneStore,
  admin: AdminStore,
  actor: string,
  origin: string,
  id: string,
  input: unknown,
): ThreeSceneAdminRow {
  const { row, changed } = adminOperation(() => scenes.setVisibility(id, input))
  if (changed) {
    admin.audit(
      actor,
      row.status === "published" ? "three-scene.restore" : "three-scene.unpublish",
      admin.snapshot().revision,
      "completed",
      `three-scene:${id}`,
    )
  }
  return project(row, origin)
}
