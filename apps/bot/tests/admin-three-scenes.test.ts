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
import { ThreeProjectStore } from "../src/three-projects/store.js"
import { house } from "./helpers/three-scene.js"

const origin = "https://scenes.example.test"
const html = '<!doctype html><script type="module" src="/assets/viewer-6a.js"></script>'
const owner = { userId: 73, chatId: -95, topicId: 12 }
let directory: string
let scenes: SceneStore
let projectStore: ThreeProjectStore
let store: AdminStore
let server: ReturnType<typeof createAdminServer>
let session: ReturnType<AdminStore["createSession"]>
const apply = vi.fn(async () => {})
const syncLog = vi.fn()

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
    `default-src 'none'; script-src ${origin}/assets/; style-src ${origin}/assets/; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
  )
}

beforeEach(async () => {
  directory = mkdtempSync(path.join(os.tmpdir(), "sumire-three-http-"))
  store = new AdminStore(path.join(directory, "admin.sqlite"), 42)
  scenes = new SceneStore(path.join(directory, "three-scenes.sqlite"))
  projectStore = new ThreeProjectStore({
    database: path.join(directory, "private", "projects.sqlite"),
    drafts: path.join(directory, "private", "drafts"),
    publicPath: path.join(directory, "public"),
    baseDomain: "showcase.example",
  })
  session = store.createSession("42")
  writeFileSync(path.join(directory, "three.html"), html)
  mkdirSync(path.join(directory, "assets"))
  writeFileSync(path.join(directory, "assets", "viewer-6a.js"), "export {}")
  server = createAdminServer(
    { origin, host: "127.0.0.1", port: 0, assets: directory },
    {
      store,
      scenes,
      projectStore,
      logger: { debug: vi.fn(), info: syncLog, warn: syncLog, error: vi.fn() },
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
  projectStore.close()
  scenes.close()
  store.close()
  rmSync(directory, { recursive: true, force: true })
  vi.clearAllMocks()
})

it("aggregates live transport failures and recoveries without exposing viewer or scene identities", async () => {
  const { id } = scenes.openCanvas(owner, "synthetic")
  const path = `/three/${id}`
  vi.spyOn(projectStore, "activeCanvasRelease").mockImplementationOnce(() => {
    throw new Error("private detail")
  })
  expect((await call(`${path}/live`)).status).toBe(500)
  expect((await call(`${path}/live`)).status).toBe(200)
  expect((await call(`${path}/data`)).status).toBe(200)
  expect(syncLog).not.toHaveBeenCalled()
  await server.stop()
  expect(syncLog).toHaveBeenCalledExactlyOnceWith("Live canvas HTTP summary", {
    "event.name": "three.canvas.sync",
    "three.data_sent": 1,
    "three.requests": 1,
    "three.failed": 1,
    "three.recoveries": 1,
  })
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
  expect(data.headers["x-sumire-live"]).toBeUndefined()
  expect(data.headers["x-sumire-revision"]).toBeUndefined()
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
    `${link}/live`,
    `${link}/data/extra`,
    `${link}?extra=1`,
  ]) {
    const result = await call(url)
    expect(result.status).toBe(404)
    expectPublicHeaders(result)
  }
})

it("serves automatic releases until replacement or withdrawal and rechecks visibility after file reads", async () => {
  const { id } = scenes.openCanvas(owner, "live")
  scenes.claimCanvas(owner, id)
  scenes.bindCanvas(owner, id, 43)
  const publish = (version: string, stage: "checkpoint" | "final" = "final") =>
    projectStore.publishCanvas(
      owner,
      projectStore.targetForCanvas(owner, id),
      version,
      {
        files: [
          { path: "index.html", bytes: Buffer.from(version) },
          { path: "texture.png", bytes: Buffer.from("texture") },
        ],
        desktop: Buffer.from("desktop"),
        mobile: Buffer.from("mobile"),
        browserVersion: "fixture",
      },
      id,
      scenes,
      () => {},
      stage,
    )
  const root = `/three/${id}/project`
  const download = `/three/${id}/download`
  expect(await call(download)).toMatchObject({
    status: 404,
    body: expect.stringContaining("請在作品發布後再試"),
  })
  const first = publish("one")
  expect((await call(download)).body).toContain(`<base href="${origin}${root}/1/">one`)
  expect(await call(`${root}/1/index.html`)).toMatchObject({ status: 200, body: "one" })
  expect(await call(`${root}/1/texture.png`, "HEAD")).toMatchObject({
    status: 200,
    body: "",
    headers: { "content-length": "7" },
  })
  publish("two", "checkpoint")
  expect((await call(download)).body).toContain(`<base href="${origin}${root}/2/">two`)
  expect((await call(`${root}/1/texture.png`)).status).toBe(404)
  expect(await call(`${root}/2/index.html`)).toMatchObject({ status: 200, body: "two" })
  const final = publish("three")
  expect(
    projectStore
      .previous(owner, final)
      ?.find((file) => file.path === "index.html")
      ?.bytes.toString(),
  ).toBe("one")
  expect((await call(`${root}/1/index.html`)).status).toBe(404)
  expect((await call(`${root}/2/texture.png`)).status).toBe(404)
  expect(await call(`${root}/3/index.html`)).toMatchObject({ status: 200, body: "three" })
  const file = path.join(
    projectStore.publicPath,
    first.projectId,
    "revisions",
    "3",
    "files",
    "texture.png",
  )
  writeFileSync(file, "changed")
  expect((await call(`${root}/3/texture.png`)).status).toBe(404)
  const current = scenes.publicCanvas.bind(scenes)
  const lookup = vi.spyOn(scenes, "publicCanvas")
  for (const url of [`${root}/3/index.html`, download]) {
    lookup.mockImplementationOnce(current).mockImplementationOnce((canvasId) => {
      scenes.unpublish(owner, id, `withdraw-during-read:${url}`)
      return current(canvasId)
    })
    expect(await call(url)).toMatchObject({ status: 404, body: "" })
    expect(lookup).toHaveBeenCalledTimes(2)
    lookup.mockClear()
    if (url !== download)
      scenes.setVisibility(id, { status: "published", expectedVisibilityRevision: 2 })
  }
})

it("serves only the active project on its original public canvas, without a project hostname", async () => {
  const { id, spec } = scenes.openCanvas(owner, "private-request")
  const path = `/three/${id}`
  const poll = async () => {
    const response = await call(`${path}/live`, "GET", { "if-none-match": "*" })
    expect(response.status).toBe(200)
    expectPublicHeaders(response)
    return JSON.parse(response.body)
  }
  const data = async (revision: number) => {
    const response = await call(`${path}/data`, "GET", { "if-none-match": "*" })
    expect(response.status).toBe(200)
    expectPublicHeaders(response)
    expect(response.headers["x-sumire-live"]).toBe("1")
    expect(response.headers["x-sumire-revision"]).toBe(String(revision))
    return JSON.parse(response.body)
  }
  expect(await call(path)).toMatchObject({
    status: 200,
    body: html,
    headers: {
      "content-security-policy": expect.stringContaining("frame-src 'self'"),
    },
  })
  expect(await poll()).toEqual({ revision: 1 })
  expect(await data(1)).toEqual(spec)
  expect((await call(`${path}/live?projectId=override`)).status).toBe(404)
  expect((await call(`${path}/live`, "POST")).status).toBe(405)
  scenes.claimCanvas(owner, id)
  scenes.bindCanvas(owner, id, 10)
  scenes.update(owner, id, 1, house, "edit")
  expect(await data(2)).toEqual(house)
  const draft = projectStore.save(
    owner,
    undefined,
    "private-build",
    {
      files: [
        {
          path: "index.html",
          bytes: Buffer.from('<script type="module" src="./assets/app.js"></script>'),
        },
        { path: "assets/app.js", bytes: Buffer.from('fetch("./model.glb")') },
        { path: "model.glb", bytes: Buffer.from("model") },
      ],
      desktop: Buffer.from("desktop"),
      mobile: Buffer.from("mobile"),
      browserVersion: "fixture",
    },
    undefined,
    id,
  )
  const token = projectStore.bindPreview(owner, draft.id, 11)
  expect(await poll()).toEqual({ revision: 2 })
  const root = `${path}/project/1/`
  const entry = `${root}index.html`
  const download = `${path}/download`
  expect((await call(entry)).status).toBe(404)
  expect((await call(download)).status).toBe(404)
  const publication = projectStore.confirm(owner, token, 11, () => {})
  expect(await poll()).toEqual({ revision: 2, projectRevision: 1 })
  const response = await call(`${path}/data`)
  expect(response.headers["x-sumire-project"]).toBeUndefined()
  expect(response.headers["x-sumire-project-revision"]).toBe("1")
  const frame = await call(entry, "GET", auth())
  expect(frame).toMatchObject({
    status: 200,
    body: '<script type="module" src="./assets/app.js"></script>',
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  })
  const saved = await call(download)
  expect(saved).toMatchObject({
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="sumire-${id}-v1.html"`,
      "cache-control": "no-store",
      "content-security-policy": expect.stringContaining("sandbox; default-src 'none'"),
      "content-length": String(Buffer.byteLength(saved.body)),
    },
  })
  expect(saved.body).toContain(`<base href="${origin}${root}">${frame.body}`)
  expect(saved.body).toContain(`script-src ${origin}${root}`)
  expect(saved.body).not.toContain(draft.projectId)
  expect(await call(download, "HEAD")).toMatchObject({
    status: 200,
    body: "",
    headers: {
      "content-disposition": saved.headers["content-disposition"],
      "content-length": saved.headers["content-length"],
    },
  })
  expect((await call(download, "POST")).status).toBe(405)
  expect((await call(download, "GET", { "sec-fetch-dest": "worker" })).status).toBe(404)
  const csp = String(frame.headers["content-security-policy"])
  for (const directive of [
    "sandbox allow-scripts",
    "default-src 'none'",
    "worker-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${origin}`,
    `script-src ${origin}${root}`,
    `connect-src ${origin}${root} blob: data:`,
  ])
    expect(csp.split("; ")).toContain(directive)
  expect(csp).not.toMatch(/allow-same-origin|unsafe-|'self'|\*/)
  const script = await call(`${root}assets/app.js`, "GET", { origin: "null" })
  expect(script).toMatchObject({
    status: 200,
    body: 'fetch("./model.glb")',
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "access-control-allow-origin": "*",
      "content-security-policy": expect.stringContaining("sandbox; default-src 'none'"),
    },
  })
  expect(script.headers["access-control-allow-credentials"]).toBeUndefined()
  expect(script.headers["set-cookie"]).toBeUndefined()
  expect((await call(`${root}assets/app.js`, "GET", { "service-worker": "script" })).status).toBe(
    404,
  )
  expect((await call(entry, "POST")).status).toBe(405)
  expect(await call(`${root}model.glb`)).toMatchObject({ status: 200, body: "model" })
  const other = scenes.openCanvas(owner, "different")
  for (const invalid of [
    `/three/${other.id}/project/1/index.html`,
    `${path}/project/2/index.html`,
    `${path}/project/01/index.html`,
    `${root}manifest.json`,
    `${root}assets/../index.html`,
    `${root}assets/%61pp.js`,
    `${entry}?draft`,
    `${download}?draft`,
    `${download}/index.html`,
    `/three/${other.id}/download`,
  ])
    expect((await call(invalid)).status).toBe(404)
  expect(await data(2)).toEqual(house)
  scenes.unpublish(owner, id, "hide")
  for (const suffix of [
    "",
    "/data",
    "/live",
    "/download",
    "/project/1/index.html",
    "/project/1/model.glb",
  ]) {
    const response = await call(path + suffix, "GET", auth())
    expect(response.status).toBe(404)
    expectPublicHeaders(response)
    expect(response.headers["x-sumire-live"]).toBeUndefined()
    expect(response.headers["x-sumire-revision"]).toBeUndefined()
  }
  scenes.setVisibility(id, { status: "published", expectedVisibilityRevision: 2 })
  expect(await poll()).toEqual({ revision: 2, projectRevision: 1 })
  expect((await call(entry)).status).toBe(200)
  projectStore.bindPublication(owner, draft.projectId, publication.withdrawToken, 12)
  projectStore.withdraw(owner, publication.withdrawToken, 12, () => {})
  expect((await call(`${path}/data`)).headers["x-sumire-project-revision"]).toBeUndefined()
  expect((await call(entry)).status).toBe(404)
  expect((await call(`${root}model.glb`)).status).toBe(404)
  expect((await call(download)).status).toBe(404)
  expect(await poll()).toEqual({ revision: 2 })
  expect(await data(2)).toEqual(house)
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
