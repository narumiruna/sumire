import { once } from "node:events"
import { createServer, type Server } from "node:http"
import { getClient, getGlobalScope, SDK_VERSION } from "@sentry/node"
import { afterEach, expect, it, vi } from "vitest"
import { createLogger, type LogfireClient, type Logger } from "../src/logging.js"
import { startApplication } from "../src/startup.js"

const servers: Server[] = []
const loggers: Logger[] = []

afterEach(async () => {
  for (const logger of loggers.splice(0)) await logger.shutdown?.()
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  }
  getGlobalScope().clearAttachments()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function listen(status?: number) {
  const received: { url: string | undefined; contentType: string | undefined; body: string }[] = []
  const server = createServer((request, response) => {
    let body = ""
    request.setEncoding("utf8")
    request.on("data", (chunk: string) => {
      body += chunk
    })
    request.on("end", () => {
      received.push({ url: request.url, contentType: request.headers["content-type"], body })
      if (status !== undefined) response.writeHead(status).end("test response")
    })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  servers.push(server)
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Missing test server port")
  return { dsn: `http://testkey@127.0.0.1:${address.port}/monitor/123`, received }
}

function setup(options: Parameters<typeof createLogger>[0]) {
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true)
  const client: LogfireClient = {
    configure: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    shutdown: vi.fn(async () => {}),
    span: vi.fn(async (_name, options) => options.callback({ setAttribute() {} })),
  }
  const logger = createLogger(options, client)
  loggers.push(logger)
  return { logger, client, output: () => stderr.mock.calls.flat().join(" ") }
}

function decodeEvent(body: string) {
  const lines = body.trimEnd().split("\n")
  expect(lines).toHaveLength(3)
  expect(JSON.parse(lines[1] ?? "")).toMatchObject({ type: "event" })
  return JSON.parse(lines[2] ?? "")
}

it("sends only prepared SDK error envelopes while preserving existing Logfire logs and spans", async () => {
  const { dsn, received } = await listen(200)
  const baselineClient = getClient()
  getGlobalScope().addAttachment({ filename: "private-attachment", data: "private-content" })
  const { logger, client } = setup({ logfireToken: "offline-token", sentryDsn: dsn })
  expect(getClient()).toBe(baselineClient)
  const callback = vi.fn(async () => 42)
  await expect(logger.span?.("telegram.request", {}, callback)).resolves.toBe(42)
  expect(callback).toHaveBeenCalledOnce()
  logger.info("not an error", { "event.name": "application.failed" })
  logger.error("not allowlisted", { "event.name": "process.unhandled_rejection" })
  logger.error("private summary", {
    "event.name": "telegram.request.failed",
    "telegram.chat_id": 8112042,
    "pi.session_id": "private-session",
    error: Object.assign(new Error("private upstream body"), { code: "ETIMEDOUT", status: 504 }),
  })
  await Promise.all([logger.shutdown?.(), logger.shutdown?.()])
  logger.error("after shutdown", { "event.name": "telegram.update.failed" })
  expect(client.configure).toHaveBeenCalledOnce()
  expect(client.info).toHaveBeenCalledOnce()
  expect(client.error).toHaveBeenCalledTimes(2)
  expect(client.shutdown).toHaveBeenCalledOnce()
  expect(client.span).toHaveBeenCalledOnce()
  expect(received).toHaveLength(1)
  const request = received[0]
  if (!request) throw new Error("Missing SDK request")
  const url = new URL(request.url ?? "", "http://test.invalid")
  expect(url.pathname).toBe("/monitor/api/123/envelope/")
  expect(url.searchParams.get("sentry_key")).toBe("testkey")
  expect(request.contentType).toBe("application/x-sentry-envelope")
  expect(decodeEvent(request.body)).toEqual({
    event_id: expect.stringMatching(/^[0-9a-f]{32}$/u),
    timestamp: expect.any(Number),
    message: "telegram.request.failed",
    fingerprint: ["telegram.request.failed"],
    level: "error",
    platform: "node",
    sdk: expect.objectContaining({ name: "sentry.javascript.node", version: SDK_VERSION }),
    tags: {
      "event.name": "telegram.request.failed",
      "error.code": "ETIMEDOUT",
      "http.status_code": "504",
    },
  })
  expect(request.body).not.toMatch(/private|8112042/u)
})

it("reports startup failure with no Logfire and removes Sentry's passive lifecycle listener", async () => {
  const { dsn, received } = await listen(200)
  const hooks = ["SIGTERM", "uncaughtException", "unhandledRejection", "beforeExit"] as const
  const before = hooks.map((event) => process.listeners(event))
  vi.spyOn(process.stderr, "write").mockImplementation(() => true)
  vi.stubEnv("SENTRY_DSN", ` ${dsn} `)
  vi.stubEnv("LOGFIRE_TOKEN", undefined)
  vi.stubEnv("BOT_ADMIN_ID", undefined)
  await expect(startApplication()).rejects.toThrow("BOT_ADMIN_ID is required")
  expect(hooks.map((event) => process.listeners(event))).toEqual(before)
  expect(received).toHaveLength(1)
  expect(decodeEvent(received[0]?.body ?? "")).toMatchObject({
    message: "application.failed",
    tags: { "event.name": "application.failed" },
  })
  expect(received[0]?.body).not.toContain("BOT_ADMIN_ID")
})

it("does not send when disabled or disclose an invalid DSN", async () => {
  const fetch = vi.spyOn(globalThis, "fetch")
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
  const unset = setup({})
  unset.logger.error("disabled", { "event.name": "application.failed" })
  const invalid = setup({ sentryDsn: "http://private-dsn:private-password@localhost/invalid" })
  invalid.logger.error("invalid", { "event.name": "application.failed" })
  await invalid.logger.shutdown?.()
  expect(fetch).not.toHaveBeenCalled()
  expect(consoleError).not.toHaveBeenCalled()
  expect(invalid.output()).toContain("telemetry.sentry.configure.failed")
  expect(invalid.output()).not.toMatch(/private-dsn|private-password/u)
})

it.each([503, undefined])(
  "isolates a Sentry delivery failure (%s) from Logfire",
  async (status) => {
    const { dsn, received } = await listen(status)
    const { logger, client, output } = setup({ logfireToken: "offline-token", sentryDsn: dsn })
    logger.error("private error", {
      "event.name": "application.failed",
      error: Object.assign(new Error("private request"), { code: "PRIVATE_CODE" }),
    })
    await logger.shutdown?.()
    expect(received).toHaveLength(1)
    expect(received[0]?.body).not.toMatch(/PRIVATE_CODE|private/u)
    expect(output()).toMatch(/telemetry\.sentry\.(?:export|shutdown)\.failed/u)
    expect(client.error).toHaveBeenCalledOnce()
    expect(client.shutdown).toHaveBeenCalledOnce()
  },
)
