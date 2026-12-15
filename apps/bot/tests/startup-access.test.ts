import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { RuntimeConfigAdmin } from "../src/admin/runtime-config.js"
import { createPiSessionFactory } from "../src/agent/pi-session-factory.js"
import { loadSettings } from "../src/config/settings.js"
import { createLogger } from "../src/logging.js"
import { SceneStore } from "../src/scenes/store.js"
import { startApplication } from "../src/startup.js"
import { createTelegramAgentBot } from "../src/telegram/bot.js"

vi.mock("../src/agent/bridge/host.js", () => ({
  AgentHost: { fromVolume: async () => ({ start: vi.fn(), close: vi.fn() }) },
}))
vi.mock("../src/admin/runtime-config.js", { spy: true })
vi.mock("../src/config/settings.js", { spy: true })
vi.mock("../src/logging.js", { spy: true })
vi.mock("../src/agent/pi-session-factory.js", { spy: true })
vi.mock("../src/telegram/bot.js", { spy: true })
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it.each(["hex", "base64"] as const)(
  "loads ENCRYPTION_KEY with %s encoding before creating consumers",
  async (encoding) => {
    const root = mkdtempSync(path.join(os.tmpdir(), "sumire-startup-key-"))
    const key = Buffer.alloc(32, 0x43).toString(encoding)
    vi.stubEnv("ENCRYPTION_KEY", key)
    vi.stubEnv("SUMIRE_SECRETS_KEY", Buffer.alloc(32, 0x44).toString("base64"))
    vi.stubEnv("FIRECRAWL_API_KEY", "")
    vi.stubEnv("MORSEL_API_KEY", "")
    const settings = {
      ...loadSettings({ BOT_TOKEN: "fixture", BOT_ADMIN_ID: "7" }, root),
      botDocumentInputEnabled: false,
    }
    writeFileSync(path.join(root, "mcp.json"), JSON.stringify({ mcpServers: {} }))
    vi.mocked(loadSettings).mockReturnValueOnce(settings)
    vi.mocked(createLogger).mockReturnValueOnce({
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      shutdown: vi.fn(async () => {}),
    })
    vi.mocked(createPiSessionFactory).mockRejectedValueOnce(new Error("Stop before model creation"))
    const closeScenes = vi.spyOn(SceneStore.prototype, "close")
    try {
      await expect(startApplication()).rejects.toThrow("Stop before model creation")
      expect(RuntimeConfigAdmin).toHaveBeenLastCalledWith(expect.anything(), key)
      expect(createPiSessionFactory).toHaveBeenLastCalledWith(
        settings,
        expect.anything(),
        expect.objectContaining({ scenes: expect.any(SceneStore) }),
        expect.anything(),
      )
      expect(closeScenes).toHaveBeenCalledOnce()
      expect(createTelegramAgentBot).not.toHaveBeenCalled()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
)

it("stops before creating sessions or polling when administration storage is unavailable", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "sumire-startup-access-"))
  const settings = loadSettings({ BOT_TOKEN: "fixture", BOT_ADMIN_ID: "7" }, root)
  writeFileSync(path.join(root, ".telegramagent"), "not a directory")
  vi.mocked(loadSettings).mockReturnValueOnce(settings)
  const shutdown = vi.fn(async () => {})
  const error = vi.fn()
  vi.mocked(createLogger).mockReturnValueOnce({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error,
    shutdown,
  })
  try {
    await expect(startApplication()).rejects.toThrow()
    expect(createPiSessionFactory).not.toHaveBeenCalled()
    expect(createTelegramAgentBot).not.toHaveBeenCalled()
    expect(shutdown).toHaveBeenCalledOnce()
    expect(error).toHaveBeenCalledWith("Application failed", {
      "event.name": "application.failed",
      error: expect.any(Error),
    })
    expect(error.mock.invocationCallOrder[0]).toBeLessThan(
      shutdown.mock.invocationCallOrder[0] ?? 0,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it("reports settings validation failure through the configured logger before shutdown", async () => {
  const failure = new Error("settings fixture")
  vi.mocked(loadSettings).mockImplementationOnce(() => {
    throw failure
  })
  const error = vi.fn()
  const shutdown = vi.fn(async () => {})
  vi.mocked(createLogger).mockReturnValueOnce({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error,
    shutdown,
  })

  await expect(startApplication()).rejects.toBe(failure)
  expect(error).toHaveBeenCalledExactlyOnceWith("Application failed", {
    "event.name": "application.failed",
    error: failure,
  })
  expect(shutdown).toHaveBeenCalledOnce()
  expect(error.mock.invocationCallOrder[0]).toBeLessThan(shutdown.mock.invocationCallOrder[0] ?? 0)
})
