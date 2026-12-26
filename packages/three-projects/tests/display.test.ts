import { once } from "node:events"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { defaultTreeAdapter, parse } from "parse5"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { digest, makeManifest, writeArtifact, writeState } from "../src/artifacts.js"
import { createThreeProjectDisplay } from "../src/display.js"
import type { ProjectFile } from "../src/types.js"

const baseDomain = "showcase.example"
const first = "1".repeat(32)
const second = "2".repeat(32)
const files = (name: string): ProjectFile[] => [
  {
    path: "index.html",
    bytes: Buffer.from(`<script type="module" src="./assets/${name}.js"></script>`),
  },
  { path: `assets/${name}.js`, bytes: Buffer.from(`import.meta.url; // ${name}`) },
  { path: "assets/model.glb", bytes: Buffer.from(`model-${name}`) },
  { path: "assets/color.png", bytes: Buffer.from(`texture-${name}`) },
]

let root: string
let publicPath: string
let server: ReturnType<typeof createThreeProjectDisplay>
let port: number

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "sumire-three-display-"))
  publicPath = join(root, "public")
  server = createThreeProjectDisplay({
    publicPath,
    baseDomain,
    canvasOrigin: `https://${baseDomain}:8443`,
  })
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

function stage(project: string, revision: number, label: string) {
  const dir = join(publicPath, project, "revisions", String(revision))
  const artifact = files(label)
  const manifest = makeManifest(artifact)
  mkdirSync(dirname(dir), { recursive: true })
  writeArtifact(dir, manifest, artifact)
  return digest(manifest)
}

function select(project: string, revision: number, manifest: string | null) {
  writeState(join(publicPath, project), JSON.stringify({ revision, manifest }))
}

describe("Three.js public display", () => {
  it("serves only the active revision at a stable entry point and hides withdrawn assets", async () => {
    const staged = stage(first, 1, "first")
    const host = hostFor(first)
    const reject = await visit(host, "/")
    expect(reject.status).toBe(404)
    expect(reject.headers["cache-control"]).toBe("no-store")
    expect((await visit(host, "/v/1/assets/model.glb")).status).toBe(404)
    select(first, 1, staged)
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
    expect(entry.headers["permissions-policy"]).toContain("publickey-credentials-create=()")
    expect(entry.headers["permissions-policy"]).toContain("publickey-credentials-get=()")
    expect(entry.headers["x-content-type-options"]).toBe("nosniff")
    expect(entry.headers["cache-control"]).toBe("no-store")
    expect(entry.body).toEqual(files("first")[0]?.bytes)
    const model = await visit(host, "/v/1/assets/model.glb")
    expect(model.headers["content-type"]).toBe("model/gltf-binary")
    expect(model.body.toString()).toBe("model-first")
    const head = await visit(host, "/v/1/assets/color.png", "HEAD")
    expect(head.status).toBe(200)
    expect(head.headers["content-type"]).toBe("image/png")
    expect(head.body).toHaveLength(0)
    const next = stage(first, 2, "second")
    expect((await visit(host, "/v/1/assets/model.glb")).body.toString()).toBe("model-first")
    expect((await visit(host, "/v/2/assets/model.glb")).status).toBe(404)
    select(first, 2, next)
    expect((await visit(host, "/")).headers.location).toBe("/v/2/index.html")
    expect((await visit(host, "/v/1/assets/model.glb")).status).toBe(404)
    expect((await visit(host, "/v/2/assets/first.js")).status).toBe(404)
    expect((await visit(host, "/v/2/assets/model.glb")).body.toString()).toBe("model-second")
    select(first, 3, null)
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

  it("downloads the current HTML with a versioned base for its public assets", async () => {
    const host = hostFor(first)
    const manifest = stage(first, 1, "first")
    expect((await visit(host, "/download")).status).toBe(404)
    select(first, 1, manifest)
    const saved = await visit(host, "/download")
    expect(saved.status).toBe(200)
    expect(saved.headers).toMatchObject({
      "content-disposition": `attachment; filename="sumire-${first}-v1.html"`,
      "content-length": String(saved.body.length),
      "cache-control": "no-store",
    })
    expect(saved.body.toString()).toContain(
      `<base href="https://${host}/v/1/">${files("first")[0]?.bytes}`,
    )
    expect((await visit(host, "/v/1/assets/first.js")).headers["access-control-allow-origin"]).toBe(
      "*",
    )
    expect(
      (await visit(host, "/v/1/index.html")).headers["access-control-allow-origin"],
    ).toBeUndefined()
    expect((await visit(host, "/download?draft")).status).toBe(404)
    select(first, 2, stage(first, 2, "second"))
    const next = await visit(host, "/download")
    expect(next.body.toString()).toContain(
      `<base href="https://${host}/v/2/">${files("second")[0]?.bytes}`,
    )
    writeFileSync(join(publicPath, first, "revisions", "2", "files", "index.html"), "changed")
    expect((await visit(host, "/download")).status).toBe(404)
    select(first, 3, null)
    expect((await visit(host, "/download")).status).toBe(404)
  })

  it.each([
    { opening: '<html lang="zh-Hant"><head data-label="作品 > demo">', padding: 0 },
    { opening: '<html lang="zh-Hant"><head data-label="作品 > demo">', padding: 300_000 },
    { opening: '<html lang="zh-Hant">', padding: 0 },
    { opening: "", padding: 0 },
  ])(
    "preserves standards mode and head $opening after $padding bytes of padding",
    async ({ opening, padding }) => {
      const dir = join(publicPath, first, "revisions", "1")
      const prologue = `\uFEFF<!-- 作品 <head> ${"x".repeat(padding)} -->\r\n<!DOCTYPE html>${opening}`
      const html = '<title>作品</title><script type="module" src="./app.js"></script>'
      const artifact = [{ path: "index.html", bytes: Buffer.from(prologue + html) }]
      const manifest = makeManifest(artifact)
      mkdirSync(dirname(dir), { recursive: true })
      writeArtifact(dir, manifest, artifact)
      select(first, 1, digest(manifest))
      const saved = await visit(hostFor(first), "/download")
      const document = parse(saved.body.toString().slice(1))
      expect(document.mode).toBe("no-quirks")
      expect(saved.body.toString().startsWith(`${prologue}<meta charset="utf-8">`)).toBe(true)
      expect(saved.body.toString().endsWith(html)).toBe(true)
      const root = document.childNodes.find(defaultTreeAdapter.isElementNode)
      const head = root?.childNodes.find(defaultTreeAdapter.isElementNode)
      expect(head?.tagName).toBe("head")
      if (opening.includes("data-label")) {
        expect(head?.attrs).toContainEqual({ name: "data-label", value: "作品 > demo" })
      }
      expect(head?.childNodes.map((node) => node.nodeName)).toEqual([
        "meta",
        "meta",
        "meta",
        "base",
        "title",
        "script",
      ])
      expect(saved.headers["content-length"]).toBe(String(saved.body.length))
    },
  )

  it("allows only the canvas origin to frame the current, verified project entry", async () => {
    const host = hostFor(first)
    const digest = stage(first, 1, "first")
    const url = "/v/1/canvas.html"
    expect((await visit(host, url)).status).toBe(404)
    select(first, 1, digest)
    const canvas = await visit(host, url)
    expect(canvas.status).toBe(200)
    const standalone = await visit(host, "/v/1/index.html")
    expect(canvas.body).toEqual(standalone.body)
    expect(canvas.headers["content-security-policy"]).toBe(
      String(standalone.headers["content-security-policy"]).replace(
        "frame-ancestors 'none'",
        `frame-ancestors https://${baseDomain}:8443`,
      ),
    )
    expect(canvas.headers["x-frame-options"]).toBeUndefined()
    expect((await visit(host, `${url}?draft`)).status).toBe(404)
    expect((await visit(host, "/v/1/assets/canvas.html")).status).toBe(404)
    select(first, 2, stage(first, 2, "second"))
    expect((await visit(host, url)).status).toBe(404)
    expect((await visit(host, "/v/2/canvas.html")).body).toEqual(files("second")[0]?.bytes)
    select(first, 3, null)
    expect((await visit(host, "/v/2/canvas.html")).status).toBe(404)
    for (const canvasOrigin of [
      "https://other.example",
      "http://showcase.example",
      "https://showcase.example/path",
    ]) {
      expect(() => createThreeProjectDisplay({ publicPath, baseDomain, canvasOrigin })).toThrow()
    }
  })

  it("queues parallel asset requests within the shared streaming budget", async () => {
    select(first, 1, stage(first, 1, "first"))
    const results = await Promise.all(
      Array.from({ length: 32 }, () => visit(hostFor(first), "/v/1/assets/color.png")),
    )
    for (const result of results) {
      expect(result.status).toBe(200)
      expect(result.body.toString()).toBe("texture-first")
    }
  })

  it("does not expose a canvas-only release through any standalone route", async () => {
    select(first, 1, stage(first, 1, "first"))
    writeFileSync(join(publicPath, first, "revisions", "1", "canvas-only"), "")
    for (const url of [
      "/",
      "/download",
      "/v/1/canvas.html",
      "/v/1/index.html",
      "/v/1/assets/first.js",
    ]) {
      expect((await visit(hostFor(first), url)).status).toBe(404)
    }
  })

  it("requires exactly one project hostname label and canonical allowlisted routes", async () => {
    select(first, 1, stage(first, 1, "first"))
    select(second, 1, stage(second, 1, "second"))
    const host = hostFor(first)
    expect((await visit(hostFor(second), "/v/1/assets/first.js")).status).toBe(404)
    expect((await visit(host, "/v/1/assets/first.js")).status).toBe(200)
    for (const invalid of [
      baseDomain,
      `${host}.invalid`,
      `extra.${host}`,
      `${first}x.${baseDomain}`,
      `${first}x${baseDomain}`,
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
    select(first, 1, stage(first, 1, "first"))
    const host = hostFor(first)
    const dir = join(publicPath, first)
    const assets = join(dir, "revisions", "1", "files", "assets")
    writeFileSync(join(assets, "unlisted.js"), "unlisted")
    writeFileSync(join(assets, "unlisted.txt"), "unlisted")
    expect((await visit(host, "/v/1/assets/unlisted.js")).status).toBe(404)
    expect((await visit(host, "/v/1/assets/unlisted.txt")).status).toBe(404)
    writeFileSync(join(assets, "model.glb"), "broken-data")
    expect((await visit(host, "/v/1/assets/model.glb")).status).toBe(404)
    rmSync(join(assets, "model.glb"))
    const matching = join(root, "matching.glb")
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
