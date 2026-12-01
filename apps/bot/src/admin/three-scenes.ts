import type { ServerResponse } from "node:http"
import {
  type ThreeSceneAdminRow,
  type ThreeSceneList,
  threeSceneIdSchema,
  threeSceneUrl,
} from "@narumitw/sumire-contracts/three-scenes"
import { type SceneStore, SceneStoreError, type SceneSummary } from "../scenes/store.js"
import { AdminError, type AdminStore } from "./store.js"

export const isPublicThreeScenePath = (pathname: string) =>
  pathname === "/three" || pathname.startsWith("/three/")

export function setPublicThreeSceneHeaders(res: ServerResponse) {
  res.setHeader("x-robots-tag", "noindex, nofollow, noarchive")
  res.setHeader(
    "content-security-policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  )
}

export function publicThreeScene(scenes: SceneStore | undefined, url: URL) {
  const route = /^\/three\/([^/]+)(\/data)?$/.exec(url.pathname)
  const id = threeSceneIdSchema.safeParse(route?.[1])
  if (!id.success || url.search) throw new AdminError(404, "Not found")
  const spec = scenes?.readPublic(id.data)
  if (!spec) throw new AdminError(404, "Not found")
  return { spec, data: Boolean(route?.[2]) }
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
