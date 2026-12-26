import { initialPolicy } from "@narumitw/sumire-policy"
import { Theme } from "@radix-ui/themes"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it } from "vitest"
import type { Inventory } from "./api.js"
import { setLocale } from "./i18n.js"
import { McpConnections, mcpObservationView, withoutMcpDiscovery } from "./mcp-connections.js"

const server: Inventory["mcp"][number] = {
  name: "fixture",
  connection: "connected",
  tools: [],
  enabled: true,
  env: { TOKEN: null },
  headers: {},
}
const policy = initialPolicy()
const snapshot = { policy, revision: 2, applied: 2, status: "applied", epoch: 1 }
function markup(connection = server, draft = policy, saved = policy) {
  return renderToStaticMarkup(
    createElement(
      Theme,
      {},
      createElement(McpConnections, {
        inventory: { tools: [], providers: [], mcp: [connection] },
        policy: draft,
        saved,
        snapshot: { ...snapshot, policy: draft },
        csrf: "fixture",
        busy: false,
        dirty: draft !== saved,
        localPending: false,
        mcpDirty: false,
        secretPending: false,
        setMcpDirty: () => {},
        markPending: () => {},
        onTools: () => {},
        onDiscoveryLost: () => {},
        run: async () => {},
        load: async () => {},
      }),
    ),
  )
}

afterEach(() => setLocale("en"))

it("removes only the lost server's exclusive names from the combined inventory", () => {
  const observation = { state: "succeeded", revision: 2, completedAt: 2000 } as const
  const other = { ...server, name: "other", tools: ["shared"], observation }
  const inventory = {
    tools: ["unrelated", "read", "shared", "exclusive"],
    builtInTools: ["read"],
    providers: [],
    mcp: [{ ...server, tools: ["shared", "read", "exclusive"], observation }, other],
  }
  const before = structuredClone(inventory)
  const next = withoutMcpDiscovery(inventory, "fixture")
  expect(next.tools).toEqual(["unrelated", "read", "shared"])
  expect(next.mcp).toEqual([{ ...server, observation: undefined }, other])
  expect(inventory).toEqual(before)
})

describe("MCP observation presentation", () => {
  it.each([
    ["zh-TW", "測試與探索 fixture", "尚未測試"],
    ["ja", "fixture をテストして検出", "未テスト"],
  ] as const)(
    "localizes %s observation labels without reading legacy prose",
    (locale, label, untested) => {
      setLocale(locale)
      expect(markup()).toContain(`aria-label="${label}"`)
      expect(markup()).toContain("fixture")
      const observation = { state: "succeeded", revision: 1, completedAt: 1000 } as const
      expect(mcpObservationView({ ...server, observation }, 2)).toMatchObject({
        label: untested,
        succeeded: false,
      })
      expect(observation.state).toBe("succeeded")
    },
  )
  it.each(["connected", "not tested", "failed", "no visible tools or unavailable"])(
    "does not parse legacy prose: %s",
    (connection) => {
      const view = mcpObservationView({ ...server, connection }, 2)
      expect(view).toMatchObject({
        label: "Unknown",
        succeeded: false,
        count: "Published tool names: Unknown",
      })
      expect(markup({ ...server, connection })).not.toContain("0 published tool names")
    },
  )

  it.each([
    [{ state: "untested" }, "Not tested"],
    [{ state: "checking", revision: 2, startedAt: 1000 }, "Checking"],
    [{ state: "failed", revision: 2, completedAt: 2000, reason: "listing" }, "Failed"],
  ] as const)("shows %j with unknown count", (observation, label) => {
    const view = mcpObservationView({ ...server, observation, tools: ["old-name"] }, 2)
    expect(view).toMatchObject({ label, succeeded: false, count: "Published tool names: Unknown" })
    expect(markup({ ...server, observation, tools: ["old-name"] })).not.toContain("old-name")
  })

  it.each([{ tools: [] }, { tools: ["mcp__fixture__read"] }])(
    "only current explicit success establishes a count: $tools",
    ({ tools }) => {
      const observation = { state: "succeeded", revision: 2, completedAt: 2000 } as const
      const view = mcpObservationView({ ...server, observation, tools }, 2)
      expect(view.label).toBe("Succeeded")
      expect(view.count).toBe(`${tools.length} published tool name${tools.length === 1 ? "" : "s"}`)
      expect(mcpObservationView({ ...server, observation, tools }, 3)).toMatchObject({
        label: "Not tested",
        succeeded: false,
        count: "Published tool names: Unknown",
      })
    },
  )

  it("keeps action names specific, visible labels short, and permission claims accurate", () => {
    const html = markup({
      ...server,
      observation: { state: "succeeded", revision: 2, completedAt: 2000 },
    })
    expect(html).toContain('aria-label="Test and discover fixture"')
    expect(html).toContain('aria-label="Edit fields for fixture"')
    expect(html).toContain("Test &amp; discover")
    expect(html).not.toContain("Test and discover fixture</button>")
    expect(html).toContain("Configuration revision 2")
    expect(html).toContain('dateTime="1970-01-01T00:00:02.000Z"')
    expect(html).toContain("No published tool names.")
    expect(html).toContain("not every remote tool")
    expect(html).toContain("without granting permissions")
    expect(html).not.toContain("Shared default")
    expect(html).toContain("Server not allowed")
    expect(html).toContain("Approved published tools: 0")
    expect(html).toContain("allow both the server and the tool")
    expect(policy.tools).toEqual([])
    expect(policy.servers).toEqual([])
  })

  it.each([
    ["en", "Saved permission", "Server allowed", "Draft: Revoke permission"],
    ["ja", "保存済みの権限", "サーバーは許可済み", "下書き：許可を取り消す"],
    ["zh-TW", "已儲存的權限", "已允許伺服器", "草稿：撤銷伺服器權限"],
  ] as const)(
    "keeps a saved grant visible alongside a draft revocation in %s",
    (locale, label, granted, revoke) => {
      setLocale(locale)
      const saved = { ...policy, servers: ["fixture"] }
      const html = markup({ ...server, enabled: false }, policy, saved)
      const summary = html.split("</dl>")[0]
      expect(summary).toContain(`<dt>${label}</dt>`)
      expect(summary).toContain(granted)
      expect(summary).toContain(revoke)
      expect(markup(server, saved, saved)).not.toContain(revoke)
    },
  )

  it("shows the server permission independently of published names and tool approval", () => {
    const current = {
      ...server,
      observation: { state: "succeeded", revision: 2, completedAt: 2000 } as const,
      tools: ["allowed", "new"],
    }
    const draft = { ...policy, tools: ["allowed", "absent"] }
    const html = markup(current, draft)
    expect(html).toContain("2 published tool names")
    expect(html).toContain("Server not allowed")
    expect(html).toContain("Approved published tools: 1")
    expect(html).toContain("Policy draft")
    expect(html).not.toContain("Draft: Allow server")
    expect(html).not.toContain("Draft: Revoke permission")
    const pending = markup(current, { ...draft, servers: ["fixture"] })
    expect(pending).toContain("Server not allowed")
    expect(pending).not.toContain("Server allowed")
    expect(pending).toContain("Draft: Allow server")
    expect(pending).toContain("Approved published tools: 1")
    expect(markup({ ...current, observation: { state: "untested" } }, draft)).toContain(
      "Approved published tools: Unknown",
    )
    expect(policy.tools).toEqual([])
    expect(policy.servers).toEqual([])
  })
})
