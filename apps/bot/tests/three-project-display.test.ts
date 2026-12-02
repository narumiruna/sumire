import { once } from "node:events"
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createThreeProjectDisplay } from "../src/three-projects/display.js"
import { ThreeProjectStore } from "../src/three-projects/store.js"
import type { ProjectArtifact } from "../src/three-projects/types.js"

const owner = { userId: 123, chatId: 123 }
const baseDomain = "showcase.example"
const authorize = () => {}
const artifact = (name: string): ProjectArtifact => ({
  files: [
    {
      path: "index.html",
      bytes: Buffer.from(`<script type="module" src="./assets/${name}.js"></script>`),
    },
    { path: `assets/${name}.js`, bytes: Buffer.from(`import.meta.url; // ${name}`) },
    { path: "assets/model.glb", bytes: Buffer.from(`model-${name}`) },
    { path: "assets/color.png", bytes: Buffer.from(`texture-${name}`) },
  ],
  desktop: Buffer.from("desktop"),
  mobile: Buffer.from("mobile"),
  browserVersion: "Fixture Chromium/159",
})

let root: string
let publicPath: string
let store: ThreeProjectStore
let server: ReturnType<typeof createThreeProjectDisplay>
let port: number

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "sumire-three-display-"))
  publicPath = join(root, "public")
  store = new ThreeProjectStore({
    database: join(root, "private", "projects.sqlite"),
    drafts: join(root, "private", "drafts"),
    publicPath,
    baseDomain,
  })
  server = createThreeProjectDisplay({ publicPath, baseDomain })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Expected listening socket")
  port = address.port
})

afterEach(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
  store.close()
  rmSync(root, { force: true, recursive: true })
})

function visit(host: string, path: string, method = "GET") {
  return new Promise<{
    status: number | undefined
    headers: Record<string, string | string[] | undefined>
    body: Buffer
  }>((resolve, reject) => {
    const sent = request(
      { hostname: "127.0.0.1", port, method, path, headers: { Host: host }, agent: false },
      (response) => {
        const chunks: Buffer[] = []
        response.on("data", (chunk: Buffer) => chunks.push(chunk))
        response.on("end", () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        )
        response.on("error", reject)
      },
    )
    sent.on("error", reject)
    sent.end()
  })
}

const hostFor = (project: string) => `${project}.${baseDomain}`

function publish(label: string, message: number) {
  const draft = store.save(owner, undefined, label, artifact(label))
  const token = store.bindPreview(owner, draft.id, message)
  return store.confirm(owner, token, message, authorize)
}

describe("Three.js public display", () => {
  it("serves only the confirmed version, changes it at a stable HTTPS URL, and withdraws direct assets", async () => {
    const draft = store.save(owner, undefined, "first", artifact("first"))
    const host = hostFor(draft.projectId)
    const reject = await visit(host, "/")
    expect(reject.status).toBe(404)
    expect(reject.headers["cache-control"]).toBe("no-store")
    expect((await visit(host, "/v/1/assets/model.glb")).status).toBe(404)
    const token = store.bindPreview(owner, draft.id, 11)
    const publication = store.confirm(owner, token, 11, authorize)
    expect(publication.url).toBe(`https://${host}/`)
    const route = await visit(host, "/")
    expect(route.status).toBe(302)
    expect(route.headers.location).toBe("/v/1/index.html")
    expect(route.headers["cache-control"]).toBe("no-store")
    const entry = await visit(host, "/v/1/index.html")
    expect(entry.status).toBe(200)
    expect(entry.headers["content-type"]).toBe("text/html; charset=utf-8")
    expect(entry.headers["content-security-policy"]).toContain("connect-src 'self'")
    expect(entry.headers["content-security-policy"]).toContain("worker-src 'none'")
    expect(entry.headers["content-security-policy"]).toContain("frame-ancestors 'none'")
    expect(entry.headers["content-security-policy"]).not.toContain("unsafe")
    expect(entry.headers["cross-origin-opener-policy"]).toBe("same-origin")
    expect(entry.headers["x-frame-options"]).toBe("DENY")
    expect(entry.headers["permissions-policy"]).toContain("camera=()")
    expect(entry.headers["x-content-type-options"]).toBe("nosniff")
    expect(entry.headers["cache-control"]).toBe("no-store")
    expect(entry.body).toEqual(artifact("first").files[0]?.bytes)
    const model = await visit(host, "/v/1/assets/model.glb")
    expect(model.headers["content-type"]).toBe("model/gltf-binary")
    expect(model.body.toString()).toBe("model-first")
    const head = await visit(host, "/v/1/assets/color.png", "HEAD")
    expect(head.status).toBe(200)
    expect(head.headers["content-type"]).toBe("image/png")
    expect(head.body).toHaveLength(0)
    const pinned = store.target(owner, 11)
    const next = store.save(owner, pinned, "second", artifact("second"))
    const nextToken = store.bindPreview(owner, next.id, 12)
    expect((await visit(host, "/v/1/assets/model.glb")).body.toString()).toBe("model-first")
    expect((await visit(host, "/v/2/assets/model.glb")).status).toBe(404)
    const latest = store.confirm(owner, nextToken, 12, authorize)
    expect(latest.url).toBe(publication.url)
    expect((await visit(host, "/")).headers.location).toBe("/v/2/index.html")
    expect((await visit(host, "/v/1/assets/model.glb")).status).toBe(404)
    expect((await visit(host, "/v/2/assets/first.js")).status).toBe(404)
    expect((await visit(host, "/v/2/assets/model.glb")).body.toString()).toBe("model-second")
    store.bindPublication(owner, latest.projectId, latest.withdrawToken, 13)
    store.withdraw(owner, latest.withdrawToken, 13, authorize)
    for (const path of [
      "/",
      "/v/2/index.html",
      "/v/2/assets/model.glb",
      "/v/1/assets/model.glb",
      "/v/3/index.html",
    ]) {
      expect((await visit(host, path)).status).toBe(404)
    }
  })

  it("requires exactly one project hostname label and canonical allowlisted routes", async () => {
    const first = publish("first", 11)
    const second = publish("second", 12)
    const host = hostFor(first.projectId)
    expect((await visit(hostFor(second.projectId), "/v/1/assets/first.js")).status).toBe(404)
    expect((await visit(host, "/v/1/assets/first.js")).status).toBe(200)
    for (const invalid of [
      baseDomain,
      `${host}.invalid`,
      `extra.${host}`,
      `${first.projectId}x.${baseDomain}`,
      `${first.projectId}x${baseDomain}`,
      `${host}:443`,
      `${host}.`,
    ]) {
      expect((await visit(invalid, "/v/1/index.html")).status).toBe(404)
    }
    for (const path of [
      "/?preview=1",
      "/v/1/index.html?",
      "/v/1/index.html?key=1",
      "/v/01/index.html",
      "/v/1/assets//first.js",
      "/v/1/assets/./first.js",
      "/v/1/assets/%66irst.js",
      "/v/1/assets\\first.js",
      "/v/1/../index.html",
      "/v/1/assets/",
      "/v/1/manifest.json",
      "/state.json",
      "/v/1/index.htm",
      `http://${host}/v/1/index.html`,
    ]) {
      expect((await visit(host, path)).status).toBe(404)
    }
    const response = await visit(host, "/v/1/index.html", "POST")
    expect(response.status).toBe(405)
    expect(response.headers.allow).toBe("GET, HEAD")
    expect(response.headers["cache-control"]).toBe("no-store")
  })

  it("fails closed on missing state, unlisted files, changed bytes, symlinks and invalid state", async () => {
    const publication = publish("first", 11)
    const host = hostFor(publication.projectId)
    const dir = join(publicPath, publication.projectId)
    const assets = join(dir, "revisions", "1", "files", "assets")
    writeFileSync(join(assets, "unlisted.js"), "unlisted")
    writeFileSync(join(assets, "unlisted.txt"), "unlisted")
    expect((await visit(host, "/v/1/assets/unlisted.js")).status).toBe(404)
    expect((await visit(host, "/v/1/assets/unlisted.txt")).status).toBe(404)
    writeFileSync(join(assets, "model.glb"), "broken-data")
    expect((await visit(host, "/v/1/assets/model.glb")).status).toBe(404)
    rmSync(join(assets, "model.glb"))
    const matching = join(root, "private", "matching.glb")
    writeFileSync(matching, "model-first")
    symlinkSync(matching, join(assets, "model.glb"))
    expect((await visit(host, "/v/1/assets/model.glb")).status).toBe(404)
    writeFileSync(join(dir, "revisions", "1", "manifest.json"), "[]")
    expect((await visit(host, "/v/1/index.html")).status).toBe(404)
    writeFileSync(join(dir, "state.json"), JSON.stringify({ revision: "1", manifest: null }))
    expect((await visit(host, "/")).status).toBe(404)
    rmSync(join(dir, "state.json"))
    expect((await visit(host, "/v/1/index.html")).status).toBe(404)
  })
})
