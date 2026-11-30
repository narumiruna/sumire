import { randomUUID } from "node:crypto"
import { createTransport, defaultStackParser, NodeClient } from "@sentry/node"
import type { LogAttributes } from "./logging-attributes.js"

const reportableEvents = new Set([
  "application.failed",
  "application.cleanup.failed",
  "application.shutdown.failed",
  "pi.session.initialization_failed",
  "pi.session.cleanup_failed",
  "telegram.api.failed",
  "telegram.request.failed",
  "telegram.transport.failed",
  "telegram.update.failed",
])

const reportableCodes = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "ETIMEDOUT",
])

export function createSentryErrorReporter(
  dsn: string | undefined,
  diagnose: (event: string) => void,
) {
  if (!dsn) return undefined
  let client: NodeClient
  try {
    const url = new URL(dsn)
    // Reject invalid DSNs before the SDK can print them to the console.
    if (
      !/^https?:$/u.test(url.protocol) ||
      !/^\w+$/u.test(url.username) ||
      !/^(?:[\w.-]+|\[[a-f\d:.]+\])$/iu.test(url.hostname) ||
      url.password ||
      url.href.includes("?") ||
      url.href.includes("#") ||
      !/\/[1-9]\d*$/u.test(url.pathname)
    ) {
      diagnose("telemetry.sentry.configure.failed")
      return undefined
    }
    client = new NodeClient({
      dsn: url.href,
      stackParser: defaultStackParser,
      integrations: [],
      traceLifecycle: "static",
      enableRuntimeChannelInjection: false,
      includeServerName: false,
      sendClientReports: false,
      transport: (options) =>
        createTransport({ ...options, bufferSize: 16 }, async ({ body }) => {
          try {
            const response = await fetch(options.url, {
              method: "POST",
              headers: { ...options.headers, "content-type": "application/x-sentry-envelope" },
              body: typeof body === "string" ? body : Buffer.from(body),
              redirect: "error",
              signal: AbortSignal.timeout(2_000),
            })
            void response.body?.cancel().catch(() => {})
            if (!response.ok) diagnose("telemetry.sentry.export.failed")
            return {
              statusCode: response.status,
              headers: {
                "retry-after": response.headers.get("retry-after"),
                "x-sentry-rate-limits": response.headers.get("x-sentry-rate-limits"),
              },
            }
          } catch {
            diagnose("telemetry.sentry.export.failed")
            throw new Error("Sentry export failed")
          }
        }),
    })
  } catch {
    diagnose("telemetry.sentry.configure.failed")
    return undefined
  }

  let closed = false
  return {
    capture(attributes: LogAttributes) {
      const name = attributes["event.name"]
      if (closed || typeof name !== "string" || !reportableEvents.has(name)) return
      const code = attributes["error.code"]
      const status = attributes["http.response.status_code"]
      const tags: Record<string, string> = { "event.name": name }
      if (typeof code === "string" && reportableCodes.has(code)) tags["error.code"] = code
      if (
        typeof status === "number" &&
        Number.isInteger(status) &&
        status >= 100 &&
        status <= 599
      ) {
        tags["http.status_code"] = String(status)
      }
      try {
        // Bypass SDK init and scope enrichment; only this prepared event may leave Sumire.
        client.sendEvent({
          event_id: randomUUID().replaceAll("-", ""),
          timestamp: Date.now() / 1_000,
          platform: "node",
          level: "error",
          message: name,
          fingerprint: [name],
          tags,
        })
      } catch {
        diagnose("telemetry.sentry.capture.failed")
      }
    },
    async shutdown() {
      if (closed) return
      closed = true
      try {
        if (!(await client.close(2_000))) diagnose("telemetry.sentry.shutdown.failed")
      } catch {
        diagnose("telemetry.sentry.shutdown.failed")
      }
    },
  }
}
