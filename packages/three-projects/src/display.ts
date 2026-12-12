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
import { threeProjectIdPattern } from "./types.js"

export const contentSecurityPolicy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ")

const headers = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": contentSecurityPolicy,
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), publickey-credentials-create=(), publickey-credentials-get=()",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
}

const maxStreamingResponses = 8
const responseDeadlineMs = 15_000

function findProject(request: IncomingMessage, domain: string): string | undefined {
  const hosts = request.headersDistinct.host
  if (hosts?.length !== 1) return
  const host = hosts[0]?.toLowerCase()
  if (!host?.endsWith(`.${domain}`)) return
  const id = host.slice(0, -domain.length - 1)
  return threeProjectIdPattern.test(id) ? id : undefined
}

function findFile(projectDir: string, url: string) {
  const versioned = /^\/v\/([1-9][0-9]{0,15})\/(.+)$/u.exec(url)
  const path = url === "/" ? "index.html" : versioned?.[2]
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
  const bytes = readArtifactFile(dir, entry)
  // A concurrent switch can withdraw the file while it is being read.
  if (readState(projectDir) !== text) return
  return { bytes, mime, location: url === "/" ? `/v/${revision}/${path}` : undefined }
}

function empty(response: ServerResponse, status: number, extra?: Record<string, string>): void {
  response.writeHead(status, { ...headers, ...extra, "Content-Length": "0" })
  response.end()
}

export function createThreeProjectDisplay({
  publicPath,
  baseDomain,
}: {
  publicPath: string
  baseDomain: string
}) {
  const domain = validateThreeProjectBaseDomain(baseDomain)
  let streaming = 0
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
        file = findFile(join(publicPath, projectId), request.url)
      } catch {
        // Invalid paths, absent files and corrupt records are all unavailable to visitors.
        return empty(response, 404)
      }
      if (!file) return empty(response, 404)
      if (file.location) return empty(response, 302, { Location: file.location })
      response.writeHead(200, {
        ...headers,
        "Content-Type": file.mime,
        "Content-Length": String(file.bytes.length),
      })
      if (request.method === "HEAD") {
        response.end()
      } else {
        streaming++
        const timeout = setTimeout(() => response.destroy(), responseDeadlineMs).unref()
        response.once("close", () => {
          clearTimeout(timeout)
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
