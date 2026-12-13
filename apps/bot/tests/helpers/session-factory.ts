import path from "node:path"
import type { ModelRuntime } from "@earendil-works/pi-coding-agent"
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node"
import type { GitHubAuth } from "../../src/admin/github-auth.js"
import { McpAdmin } from "../../src/admin/mcp.js"
import { RuntimeConfigAdmin } from "../../src/admin/runtime-config.js"
import type { AdminStore } from "../../src/admin/store.js"
import { nativeCodingTools } from "../../src/agent/durable/tools.js"
import { createPiSessionFactory } from "../../src/agent/pi-session-factory.js"
import type { Settings } from "../../src/config/settings.js"
import type { Logger } from "../../src/logging.js"
import type { SceneStore } from "../../src/scenes/store.js"
import type { ChannelImageIndex } from "../../src/telegram/channel-images.js"
import { TestAdminStore } from "./admin-store.js"

export async function createTestSessionFactory(
  settings: Settings,
  logger: Logger,
  images?: ChannelImageIndex,
  runtime?: ModelRuntime,
  supplied?: {
    store: AdminStore
    mcp: McpAdmin
    runtime?: RuntimeConfigAdmin
    github?: GitHubAuth
    scenes?: SceneStore
    sendCanvas?: Parameters<typeof createPiSessionFactory>[2]["sendCanvas"]
    projects?: Parameters<typeof createPiSessionFactory>[2]["projects"]
  },
) {
  // Legacy harness/transport fixtures deliberately keep local execution.
  // Production defaults are exercised independently by gondolin tests.
  const localExecution = async (options: {
    shellEnvironment(signal?: AbortSignal): Promise<NodeJS.ProcessEnv>
    authorizeShell(): (environment: NodeJS.ProcessEnv) => void
  }) => ({
    cwd: settings.botWorkdir,
    tools: await nativeCodingTools(options.shellEnvironment, options.authorizeShell),
    env: () => new NodeExecutionEnv({ cwd: settings.botWorkdir }),
    close: async () => {},
  })
  if (supplied)
    return {
      ...(await createPiSessionFactory(
        settings,
        logger,
        supplied,
        images,
        runtime,
        localExecution,
      )),
      control: supplied.store,
      runtime: supplied.runtime,
    }
  const store = new TestAdminStore(
    path.join(settings.projectRoot, "fixture-admin.sqlite"),
    new Set([7, 8, 42, 43, 123, 456, -100]),
    settings.botAdminId,
  )
  const runtimeConfig = new RuntimeConfigAdmin(store, Buffer.alloc(32, 7).toString("base64"))
  const mcp = new McpAdmin(store, settings.botWorkdir, runtimeConfig)
  await mcp.import(settings.botMcpConfigPath)
  const factory = await createPiSessionFactory(
    settings,
    logger,
    { store, mcp, runtime: runtimeConfig },
    images,
    runtime,
    localExecution,
  )
  // The fixture explicitly approves a finite tool/model catalog, never arbitrary chat IDs.
  if (store.snapshot().policy.models.length === 0) {
    const policy = store.snapshot().policy
    policy.models = (factory.modelRuntime?.getModels() ?? [])
      .filter((m) => m.provider === "openai" || m.provider === "anthropic")
      .map((m) => `${m.provider}/${m.id}`)
      .slice(0, 512)
    policy.model = "openai/gpt-6.1-sol"
    policy.thinking = factory.modelRuntime?.getModel("openai", "gpt-6.1-sol")?.reasoning
      ? "low"
      : "off"
    policy.servers = mcp.config().servers.map((server) => server.name)
    // Approve the finite MCP fixture protocol, including tools used by replacement tests.
    const fixtureTools = ["echo", "error", "change_tools", "new_tool", "a_b", "ready", "hold"]
    policy.tools = [
      ...(factory.toolNames ?? []),
      ...policy.servers.flatMap((server) => fixtureTools.map((tool) => `mcp__${server}__${tool}`)),
    ]
    store.db.prepare("UPDATE settings SET policy=? WHERE id=1").run(JSON.stringify(policy))
    store.applied(store.snapshot().revision, true)
  }
  return { ...factory, control: store, runtime: runtimeConfig }
}
