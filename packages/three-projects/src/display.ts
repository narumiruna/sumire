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

const directives = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self' blob: data:",
  "worker-src 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'none'",
].join("; ")
export const contentSecurityPolicy = `${directives}; frame-ancestors 'none'`

// The project has an opaque origin even on direct navigation. Only this revision supplies code or data.
export function canvasPolicy(root: string, ancestor: string) {
  return [
    "sandbox allow-scripts",
    "default-src 'none'",
    `script-src ${root}`,
    `style-src ${root}`,
    `img-src ${root} data: blob:`,
    `font-src ${root}`,
    `connect-src ${root} blob: data:`,
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${ancestor}`,
  ].join("; ")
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
    redirect?: string,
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
      if (redirect) return empty(response, 302, { Location: redirect })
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
    version: string,
    path: string,
    current: () => CanvasRelease | undefined,
  ) => {
    try {
      const release = current()
      if (
        !release ||
        !threeProjectIdPattern.test(release.projectId) ||
        !threeProjectIdPattern.test(canvasId) ||
        String(release.revision) !== version
      )
        return empty(response, 404)
      const file = findFile(join(publicPath, release.projectId), path, version, release)
      if (!file) return empty(response, 404)
      const root = `${origin}/three/${canvasId}/project/${version}/`
      await send(
        response,
        file,
        {
          ...headers,
          "Access-Control-Allow-Origin": "*",
          "Cross-Origin-Resource-Policy": "cross-origin",
          "Content-Security-Policy":
            path === "index.html"
              ? canvasPolicy(root, origin)
              : "sandbox; default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        },
        () => {
          const latest = current()
          return (
            latest?.projectId === release.projectId &&
            latest.revision === release.revision &&
            latest.manifest === release.manifest
          )
        },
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
      const path = request.url === "/" || canvas ? "index.html" : versioned?.[2]
      if (!path) return empty(response, 404)
      try {
        const file = findFile(join(publicPath, projectId), path, versioned?.[1])
        if (!file) return empty(response, 404)
        const redirect = request.url === "/" ? `/v/${file.revision}/index.html` : undefined
        void send(response, file, canvas ? embedded : standalone, () => true, redirect)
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
