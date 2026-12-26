import { lstatSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { dirname, join } from "node:path"
import {
  artifactType,
  assertDirectory,
  parseState,
  readDisplayFile,
  readManifest,
  readState,
} from "./artifacts.js"
import { validateThreeProjectBaseDomain } from "./domain.js"
import { threeProjectIdPattern, threeProjectLimits } from "./types.js"

function projectDirectives(root: string, base = "'none'") {
  return [
    "default-src 'none'",
    `script-src ${root}`,
    `style-src ${root}`,
    `img-src ${root} data: blob:`,
    `font-src ${root}`,
    `connect-src ${root} blob: data:`,
    "worker-src 'none'",
    "object-src 'none'",
    `base-uri ${base}`,
    "form-action 'none'",
  ].join("; ")
}

const directives = projectDirectives("'self'")
export const contentSecurityPolicy = `${directives}; frame-ancestors 'none'`

// The project has an opaque origin even on direct navigation. Only this revision supplies code or data.
export function canvasPolicy(root: string, ancestor: string) {
  return `sandbox allow-scripts; ${projectDirectives(root)}; frame-ancestors ${ancestor}`
}

const headers = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": contentSecurityPolicy,
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), publickey-credentials-create=(), publickey-credentials-get=()",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
}
const standalone = { ...headers, "X-Frame-Options": "DENY" }
const publicAssets = {
  "Access-Control-Allow-Origin": "*",
  "Cross-Origin-Resource-Policy": "cross-origin",
}
const standaloneAssets = { ...standalone, ...publicAssets }
const inertPolicy =
  "sandbox; default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

const maxStreamingResponses = 8
// Keep the old 8 × 24 MiB envelope, or admit one entire larger release.
const maxStreamingBytes = Math.max(192 * 1024 * 1024, threeProjectLimits.artifactBytes)

function findProject(request: IncomingMessage, domain: string): string | undefined {
  const hosts = request.headersDistinct.host
  if (hosts?.length !== 1) return
  const host = hosts[0]?.toLowerCase()
  if (!host?.endsWith(`.${domain}`)) return
  const id = host.slice(0, -domain.length - 1)
  return threeProjectIdPattern.test(id) ? id : undefined
}

interface CanvasRelease {
  projectId: string
  revision: number
  manifest: string
}

function findFile(projectDir: string, path: string, version?: string, expected?: CanvasRelease) {
  const mime = artifactType(path)
  if (!mime) return
  const text = readState(projectDir)
  if (!text) return
  const { revision, manifest } = parseState(text)
  if (!manifest || (version !== undefined && version !== String(revision))) return
  if (expected && (revision !== expected.revision || manifest !== expected.manifest)) return
  const dir = join(projectDir, "revisions", String(revision))
  assertDirectory(dirname(dir))
  const entry = readManifest(dir, manifest).find((entry) => entry.path === path)
  if (!entry || (!expected && lstatSync(join(dir, "canvas-only"), { throwIfNoEntry: false })))
    return
  return { dir, entry, mime, revision, current: () => readState(projectDir) === text }
}

function empty(response: ServerResponse, status: number, extra?: Record<string, string>): void {
  const defaults = response.hasHeader("Content-Security-Policy") ? {} : standalone
  response.writeHead(status, { ...defaults, ...extra, "Content-Length": "0" })
  response.end()
}

// Keep relative module and asset URLs on the verified revision when opened from disk.
// Inspect only the prologue and write slices to avoid copying a potentially large entry file.
function downloadHtml(response: ServerResponse, bytes: Buffer, root: string, filename: string) {
  // Place the policy before any project element, but preserve the BOM and standards mode.
  const prologue = bytes.subarray(0, 1024).toString("utf8")
  const offset = Buffer.byteLength(/^\s*(?:<!doctype\s+html\s*>)?/iu.exec(prologue)?.[0] ?? "")
  const meta = Buffer.from(
    `<meta charset="utf-8"><meta name="referrer" content="no-referrer">` +
      `<meta http-equiv="Content-Security-Policy" content="${projectDirectives(root, root)}">` +
      `<base href="${root}">`,
  )
  response.writeHead(200, {
    ...standalone,
    "Content-Security-Policy": inertPolicy,
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Content-Length": String(bytes.length + meta.length),
  })
  if (response.req.method === "HEAD") {
    response.end()
    return
  }
  if (offset) response.write(bytes.subarray(0, offset))
  response.write(meta)
  response.end(bytes.subarray(offset))
}

function createFileSender() {
  let streaming = 0
  let streamingBytes = 0
  // Browsers can request an entire scene's textures in one burst over HTTP/2.
  const queue = new Set<() => void>()
  function reserve(size: number) {
    if (streaming >= maxStreamingResponses || size > maxStreamingBytes - streamingBytes)
      return false
    streaming++
    streamingBytes += size
    return true
  }

  function waitForSlot(response: ServerResponse, size: number) {
    return new Promise<boolean>((resolve) => {
      const finish = (reserved: boolean) => {
        clearTimeout(timer)
        queue.delete(resume)
        response.off("close", cancel)
        resolve(reserved)
      }
      const cancel = () => finish(false)
      const resume = () => {
        if (reserve(size)) finish(true)
      }
      const timer = setTimeout(cancel, 15_000).unref()
      response.once("close", cancel)
      queue.add(resume)
    })
  }

  return async (
    response: ServerResponse,
    file: NonNullable<ReturnType<typeof findFile>>,
    policy: Record<string, string>,
    stillPublic: () => boolean,
    action?: { redirect: string } | { downloadRoot: string; id: string },
  ) => {
    const size = file.entry.size
    if (
      !reserve(size) &&
      (queue.size >= threeProjectLimits.files || !(await waitForSlot(response, size)))
    ) {
      if (!response.destroyed) empty(response, 503, { Connection: "close" })
      return
    }
    const stop = new AbortController()
    const deadline = Math.max(15_000, Math.ceil(size / (1024 * 1024)) * 1000)
    const timeout = setTimeout(() => response.destroy(), deadline).unref()
    response.setTimeout(15_000, () => response.destroy())
    response.once("close", () => {
      clearTimeout(timeout)
      stop.abort()
      streamingBytes -= size
      streaming--
      for (const resume of queue) {
        resume()
        if (streaming >= maxStreamingResponses) break
      }
    })
    try {
      const bytes = await readDisplayFile(file.dir, file.entry, stop.signal)
      if (response.destroyed) return
      if (!file.current() || !stillPublic()) return empty(response, 404)
      if (action && "redirect" in action) return empty(response, 302, { Location: action.redirect })
      if (action)
        return downloadHtml(
          response,
          bytes,
          action.downloadRoot,
          `sumire-${action.id}-v${file.revision}.html`,
        )
      response.writeHead(200, {
        ...policy,
        "Content-Type": file.mime,
        "Content-Length": String(size),
      })
      response.end(response.req.method === "HEAD" ? undefined : bytes)
    } catch {
      if (response.headersSent) response.destroy()
      else if (!response.destroyed) empty(response, 404)
    }
  }
}

export function createCanvasDisplay(publicPath: string, origin: string) {
  const send = createFileSender()
  return async (
    response: ServerResponse,
    canvasId: string,
    target: { version: string; path: string } | "download",
    current: () => CanvasRelease | undefined,
  ) => {
    try {
      const release = current()
      if (!release && target === "download") {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
        response.end("目前沒有可下載的公開版本。請在作品發布後再試。")
        return
      }
      if (
        !release ||
        !threeProjectIdPattern.test(release.projectId) ||
        !threeProjectIdPattern.test(canvasId)
      )
        return empty(response, 404)
      const version = String(release.revision)
      if (target !== "download" && target.version !== version) return empty(response, 404)
      const path = target === "download" ? "index.html" : target.path
      const file = findFile(join(publicPath, release.projectId), path, version, release)
      if (!file) return empty(response, 404)
      const root = `${origin}/three/${canvasId}/project/${version}/`
      await send(
        response,
        file,
        {
          ...headers,
          ...publicAssets,
          "Content-Security-Policy":
            path === "index.html" ? canvasPolicy(root, origin) : inertPolicy,
        },
        () => {
          const latest = current()
          return (
            latest?.projectId === release.projectId &&
            latest.revision === release.revision &&
            latest.manifest === release.manifest
          )
        },
        target === "download" ? { downloadRoot: root, id: canvasId } : undefined,
      )
    } catch {
      if (!response.headersSent) empty(response, 404)
    }
  }
}

export function createThreeProjectDisplay({
  publicPath,
  baseDomain,
  canvasOrigin,
}: {
  publicPath: string
  baseDomain: string
  canvasOrigin?: string
}) {
  const domain = validateThreeProjectBaseDomain(baseDomain)
  const origin = new URL(canvasOrigin ?? `https://${domain}`)
  if (
    origin.protocol !== "https:" ||
    origin.hostname !== domain ||
    (canvasOrigin !== undefined && origin.origin !== canvasOrigin)
  )
    throw new Error("Invalid Three.js canvas origin")
  const embedded = {
    ...headers,
    "Content-Security-Policy": `${directives}; frame-ancestors ${origin.origin}`,
  }
  const send = createFileSender()
  const server = createServer(
    {
      maxHeaderSize: 8192,
      headersTimeout: 5000,
      requestTimeout: 5000,
      keepAliveTimeout: 2000,
      connectionsCheckingInterval: 1000,
    },
    (request, response) => {
      const projectId = findProject(request, domain)
      if (!projectId || !request.url) return empty(response, 404)
      if (request.method !== "GET" && request.method !== "HEAD")
        return empty(response, 405, { Allow: "GET, HEAD", Connection: "close" })
      if (
        request.headers["transfer-encoding"] !== undefined ||
        (request.headers["content-length"] !== undefined &&
          request.headers["content-length"] !== "0")
      ) {
        return empty(response, 400, { Connection: "close" })
      }
      const versioned = /^\/v\/([1-9][0-9]{0,15})\/(.+)$/u.exec(request.url)
      const canvas = versioned?.[2] === "canvas.html"
      const download = request.url === "/download"
      const path = request.url === "/" || canvas || download ? "index.html" : versioned?.[2]
      if (!path) return empty(response, 404)
      try {
        const file = findFile(join(publicPath, projectId), path, versioned?.[1])
        if (!file) return empty(response, 404)
        const action = download
          ? { downloadRoot: `https://${projectId}.${domain}/v/${file.revision}/`, id: projectId }
          : request.url === "/"
            ? { redirect: `/v/${file.revision}/index.html` }
            : undefined
        const policy = canvas ? embedded : path === "index.html" ? standalone : standaloneAssets
        void send(response, file, policy, () => true, action)
      } catch {
        return empty(response, 404)
      }
    },
  )
  server.maxConnections = 64
  server.on("checkContinue", (_request, response) => empty(response, 417, { Connection: "close" }))
  server.on("checkExpectation", (_request, response) =>
    empty(response, 417, { Connection: "close" }),
  )
  server.on("clientError", (_error, socket) => socket.destroy())
  return server
}
