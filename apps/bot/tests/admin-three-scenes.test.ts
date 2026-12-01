import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { text } from "node:stream/consumers"
import type { ModelRuntime } from "@earendil-works/pi-coding-agent"
import {
  threeSceneAdminRowSchema,
  threeSceneListSchema,
  threeSceneUrl,
} from "@narumitw/sumire-contracts/three-scenes"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { McpAdmin } from "../src/admin/mcp.js"
import { ProviderAdmin } from "../src/admin/providers.js"
import { createAdminServer } from "../src/admin/server.js"
import { AdminStore } from "../src/admin/store.js"
import { SceneStore } from "../src/scenes/store.js"
import { house } from "./helpers/three-scene.js"

const origin = "https://scenes.example.test"
const html = '<!doctype html><script type="module" src="/assets/viewer-6a.js"></script>'
const owner = { userId: 73, chatId: -95, topicId: 12 }
let directory: string
let scenes: SceneStore
let store: AdminStore
let server: ReturnType<typeof createAdminServer>
let session: ReturnType<AdminStore["createSession"]>
const apply = vi.fn(async () => {})

async function call(
  url: string,
  method = "GET",
  headers: Record<string, string> = {},
  input?: unknown,
) {
  const body = input === undefined ? undefined : JSON.stringify(input)
  return new Promise<{
    status: number | undefined
    headers: Record<string, unknown>
    body: string
  }>((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port: (server.server.address() as AddressInfo).port,
        path: url,
        method,
        headers: {
          host: new URL(origin).host,
          ...(body ? { "content-length": String(Buffer.byteLength(body)) } : {}),
          ...headers,
        },
      },
      (res) => {
        void text(res).then(
          (response) => resolve({ status: res.statusCode, headers: res.headers, body: response }),
          reject,
        )
      },
    )
    req.on("error", reject)
    req.end(body)
  })
}
const auth = () => ({
  cookie: `__Host-sumire-session=${session.value}`,
  origin,
  "x-csrf-token": session.csrf,
  "content-type": "application/json",
})
function expectPublicHeaders(result: Awaited<ReturnType<typeof call>>) {
  expect(result.headers).toMatchObject({
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-robots-tag": "noindex, nofollow, noarchive",
  })
  expect(result.headers["set-cookie"]).toBeUndefined()
  expect(result.headers["content-security-policy"]).toBe(
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  )
}

beforeEach(async () => {
  directory = mkdtempSync(path.join(os.tmpdir(), "sumire-three-http-"))
  store = new AdminStore(path.join(directory, "admin.sqlite"), 42)
  scenes = new SceneStore(path.join(directory, "three-scenes.sqlite"))
  session = store.createSession("42")
  writeFileSync(path.join(directory, "three.html"), html)
  mkdirSync(path.join(directory, "assets"))
  writeFileSync(path.join(directory, "assets", "viewer-6a.js"), "export {}")
  server = createAdminServer(
    { origin, host: "127.0.0.1", port: 0, assets: directory },
    {
      store,
      scenes,
      mcp: new McpAdmin(store, directory),
      providers: new ProviderAdmin({} as ModelRuntime, store),
      apply,
      tools: () => [],
    },
  )
  await server.start()
})
afterEach(async () => {
  await server.stop()
  scenes.close()
  store.close()
  rmSync(directory, { recursive: true, force: true })
  vi.clearAllMocks()
})

it("serves only the pinned viewer and raw published payload on unauthenticated GET", async () => {
  const scene = scenes.create(owner, house, "publish")
  const link = `/three/${scene.id}`
  const page = await call(link)
  expect(page).toMatchObject({
    status: 200,
    body: html,
    headers: { "content-type": "text/html; charset=utf-8" },
  })
  expectPublicHeaders(page)
  const data = await call(`${link}/data`, "GET", { cookie: "__Host-sumire-session=invalid" })
  expect(data).toMatchObject({
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
  })
  expect(JSON.parse(data.body)).toEqual(house)
  expectPublicHeaders(data)
  expect(await call("/assets/viewer-6a.js")).toMatchObject({ status: 200, body: "export {}" })
  expect((await call("/three.html")).status).toBe(404)
  expect((await call(link, "GET", { host: "other.example.test" })).status).toBe(400)
  expect((await call("/api/settings")).status).toBe(401)
  expect((await call("/api/three-scenes")).status).toBe(401)
  for (const method of ["HEAD", "POST", "PUT", "DELETE", "OPTIONS"]) {
    const result = await call(`${link}/data`, method)
    expect(result).toMatchObject({ status: 405, headers: { allow: "GET" } })
    expectPublicHeaders(result)
  }
  for (const url of [
    "/three",
    `/three/${"f".repeat(32)}`,
    `/three/${"f".repeat(32)}/data`,
    `/three/${"A".repeat(32)}`,
    `${link}.html`,
    `${link}/data/extra`,
    `${link}?extra=1`,
  ]) {
    const result = await call(url)
    expect(result.status).toBe(404)
    expectPublicHeaders(result)
  }
})

it("requires an administrator session, exact Origin, and CSRF before changing visibility", async () => {
  const { id } = scenes.create(owner, house, "publish")
  const url = `/api/three-scenes/${id}/visibility`
  const input = { status: "unpublished", expectedVisibilityRevision: 1 }
  expect((await call(url, "PUT", {}, input)).status).toBe(401)
  expect(
    (await call(url, "PUT", { ...auth(), origin: "https://wrong.example.test" }, input)).status,
  ).toBe(403)
  const noCsrf: Record<string, string> = auth()
  delete noCsrf["x-csrf-token"]
  expect((await call(url, "PUT", noCsrf, input)).status).toBe(403)
  expect((await call(url, "PUT", { ...auth(), origin: "" }, input)).status).toBe(403)
  expect((await call(url, "PUT", auth(), { ...input, title: "Must not change" })).status).toBe(400)
  expect((await call(url, "PUT", auth(), { ...input, status: "deleted" })).status).toBe(400)
  expect((await call(url, "DELETE", auth(), input)).status).toBe(405)
  expect(
    (await call(`/api/three-scenes/${"f".repeat(32)}/visibility`, "PUT", auth(), input)).status,
  ).toBe(404)
  expect(scenes.readPublic(id)).toEqual(house)
  expect(store.listAudit(0)).toEqual([])
})

it("unpublishes and restores the original URL without touching content or policy and audits only applied changes", async () => {
  const { id } = scenes.create(owner, house, "publish")
  const url = `/api/three-scenes/${id}/visibility`
  const before = store.snapshot()
  const unpublish = { status: "unpublished", expectedVisibilityRevision: 1 }
  const hidden = await call(url, "PUT", auth(), unpublish)
  expect(hidden.status).toBe(200)
  const row = threeSceneAdminRowSchema.parse(JSON.parse(hidden.body))
  expect(row).toMatchObject({
    id,
    title: house.title,
    status: "unpublished",
    visibilityRevision: 2,
    url: threeSceneUrl(origin, id),
  })
  for (const publicUrl of [`/three/${id}`, `/three/${id}/data`]) {
    const result = await call(publicUrl, "GET", auth())
    expect(result.status).toBe(404)
    expectPublicHeaders(result)
  }
  expect((await call(url, "PUT", auth(), unpublish)).status).toBe(409)
  const unchanged = await call(url, "PUT", auth(), { ...unpublish, expectedVisibilityRevision: 2 })
  expect(threeSceneAdminRowSchema.parse(JSON.parse(unchanged.body))).toEqual(row)
  const revised = { ...house, title: "House with edits while hidden" }
  scenes.update(owner, id, 1, revised, "edit")
  expect((await call(`/three/${id}/data`)).status).toBe(404)
  const restored = await call(url, "PUT", auth(), {
    status: "published",
    expectedVisibilityRevision: 2,
  })
  expect(restored.status).toBe(200)
  expect(threeSceneAdminRowSchema.parse(JSON.parse(restored.body))).toMatchObject({
    ...row,
    title: revised.title,
    status: "published",
    visibilityRevision: 3,
    updatedAt: expect.any(String),
  })
  expect(JSON.parse((await call(`/three/${id}/data`)).body)).toEqual(revised)
  expect(await call(`/three/${id}`)).toMatchObject({ status: 200, body: html })
  expect(store.snapshot()).toEqual(before)
  expect(apply).not.toHaveBeenCalled()
  expect(store.listAudit(0)).toEqual([
    expect.objectContaining({
      actor: "42",
      operation: "three-scene.restore",
      outcome: "completed",
      target: `three-scene:${id}`,
    }),
    expect.objectContaining({
      actor: "42",
      operation: "three-scene.unpublish",
      outcome: "completed",
      target: `three-scene:${id}`,
    }),
  ])
})

it("validates bounded list filters and returns a private metadata-only page with a canonical URL", async () => {
  const list = async (suffix = "") => {
    const result = await call(`/api/three-scenes${suffix}`, "GET", {
      ...auth(),
      "x-forwarded-host": "untrusted.example.test",
    })
    expect(result.status).toBe(200)
    return threeSceneListSchema.parse(JSON.parse(result.body))
  }
  expect(await list()).toEqual({ items: [], hasScenes: false })
  const matched = Array.from({ length: 26 }, (_, i) =>
    scenes.create(owner, { ...house, title: `House ${i}` }, `publish-${i}`),
  )
  const hidden = scenes.create(owner, house, "hide")
  scenes.unpublish(owner, hidden.id, "unpublish")
  scenes.create(owner, { ...house, title: "Castle" }, "other")
  expect(await list("?q=absent")).toEqual({ items: [], hasScenes: true })
  expect((await list("?status=unpublished")).items.map(({ id }) => id)).toEqual([hidden.id])
  const first = await list("?q=house&status=published")
  expect(first.items).toHaveLength(25)
  expect(first.next).toBeDefined()
  const second = await list(`?q=house&status=published&cursor=${first.next}`)
  expect(second.items).toHaveLength(1)
  expect(second.next).toBeUndefined()
  expect(new Set([...first.items, ...second.items].map(({ id }) => id))).toEqual(
    new Set(matched.map(({ id }) => id)),
  )
  expect(first.items[0]?.url).toBe(threeSceneUrl(origin, first.items[0]?.id ?? ""))
  for (const suffix of [
    "?status=all",
    "?q=one&q=two",
    "?limit=1000",
    `?q=${"A".repeat(121)}`,
    "?cursor=invalid",
    `?q=castle&status=published&cursor=${first.next}`,
  ]) {
    expect((await call(`/api/three-scenes${suffix}`, "GET", auth())).status).toBe(400)
  }
})
