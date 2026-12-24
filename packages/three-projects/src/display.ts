import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { dirname, join } from "node:path"
import {
  artifactType,
  assertDirectory,
  parseState,
  readArtifactFile,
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

function findFile(projectDir: string, url: string, remaining: number) {
  const versioned = /^\/v\/([1-9][0-9]{0,15})\/(.+)$/u.exec(url)
  const canvas = versioned?.[2] === "canvas.html"
  const path = url === "/" || canvas ? "index.html" : versioned?.[2]
  const mime = path && artifactType(path)
  if (!path || !mime) return
  const text = readState(projectDir)
  if (!text) return
  const { revision, manifest } = parseState(text)
  if (!manifest || (versioned && versioned[1] !== String(revision))) return
  const dir = join(projectDir, "revisions", String(revision))
  assertDirectory(dirname(dir))
  const entry = readManifest(dir, manifest).find((entry) => entry.path === path)
  if (!entry) return
  if (entry.size > remaining) return "busy" as const
  const bytes = readArtifactFile(dir, entry)
  // A concurrent switch can withdraw the file while it is being read.
  if (readState(projectDir) !== text) return
  return { bytes, mime, canvas, location: url === "/" ? `/v/${revision}/${path}` : undefined }
}

function empty(response: ServerResponse, status: number, extra?: Record<string, string>): void {
  response.writeHead(status, { ...standalone, ...extra, "Content-Length": "0" })
  response.end()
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
  let streaming = 0
  let streamingBytes = 0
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
      if (streaming >= maxStreamingResponses) return empty(response, 503, { Connection: "close" })
      let file: ReturnType<typeof findFile>
      try {
        file = findFile(
          join(publicPath, projectId),
          request.url,
          maxStreamingBytes - streamingBytes,
        )
      } catch {
        // Invalid paths, absent files and corrupt records are all unavailable to visitors.
        return empty(response, 404)
      }
      if (file === "busy") return empty(response, 503, { Connection: "close" })
      if (!file) return empty(response, 404)
      if (file.location) return empty(response, 302, { Location: file.location })
      response.writeHead(200, {
        ...(file.canvas ? embedded : standalone),
        "Content-Type": file.mime,
        "Content-Length": String(file.bytes.length),
      })
      if (request.method === "HEAD") {
        response.end()
      } else {
        const size = file.bytes.length
        streaming++
        streamingBytes += size
        response.setTimeout(15_000, () => response.destroy())
        const deadline = Math.max(15_000, Math.ceil(size / (1024 * 1024)) * 1000)
        const timeout = setTimeout(() => response.destroy(), deadline).unref()
        response.once("close", () => {
          clearTimeout(timeout)
          streamingBytes -= size
          streaming--
        })
        response.end(file.bytes)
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
