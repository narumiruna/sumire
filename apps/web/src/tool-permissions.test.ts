import { effectivePolicy, initialPolicy, validateReferences } from "@narumitw/sumire-policy"
import { Theme } from "@radix-ui/themes"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it } from "vitest"
import type { Inventory } from "./api.js"
import { locales, setLocale, translate } from "./i18n.js"
import {
  groupPermissionActions,
  mcpPermissionGroups,
  type PermissionFilter,
  permissionChangeCount,
  permissionMatches,
  permissionNames,
  permissionResult,
  permissionSummary,
  ToolPermissions,
  toolPermissionGroups,
  visiblePermissionGroups,
} from "./tool-permissions.js"

const server = {
  name: "fixture",
  tools: ["mcp__fixture__new"],
  connection: "not tested",
  env: {},
  headers: {},
}
const inventory: Inventory = {
  tools: ["read"],
  builtInTools: ["read"],
  providers: [],
  mcp: [server],
}

afterEach(() => setLocale("en"))

const read = { key: "tools", name: "read" } as const
const mcpTool = { key: "tools", name: "mcp__fixture__new", server: "fixture" } as const
const gate = { key: "servers", name: "fixture" } as const

describe("shared tool permissions", () => {
  it.each([
    ["zh-TW", "未選取", "允許", "伺服器閘門阻擋", "內建工具"],
    ["ja", "未選択", "許可", "サーバーゲートで拒否", "組み込みツール"],
  ] as const)(
    "localizes %s labels without changing policy or server names",
    (locale, notSelected, allowed, blocked, builtIn) => {
      setLocale(locale)
      const policy = initialPolicy()
      policy.tools = [mcpTool.name]
      expect(permissionResult(read, policy)).toEqual({
        selected: false,
        blocked: false,
        statusLabel: notSelected,
      })
      expect(permissionResult(mcpTool, policy)).toEqual({
        selected: true,
        blocked: true,
        statusLabel: blocked,
      })
      expect(toolPermissionGroups(["read"], inventory)[0]?.label).toBe(builtIn)
      policy.servers = ["fixture"]
      expect(permissionResult(mcpTool, policy)).toEqual({
        selected: true,
        blocked: false,
        statusLabel: allowed,
      })
      expect(policy.tools).toEqual([mcpTool.name])
      expect(policy.servers).toEqual(["fixture"])
    },
  )

  it.each(locales)("keeps native paths and permission names in the %s guidance", (locale) => {
    const summary = translate(locale, "permissions.trustSummary")
    for (const name of ["Telegram", "/bash", "Pi", "just_bash"]) {
      expect(summary).toContain(name)
    }
    const warning = translate(locale, "permissions.hostWarning")
    for (const name of ["/workspace", "/skills", "/threejs", "just_bash", "QEMU", "MCP"]) {
      expect(warning).toContain(name)
    }
  })

  it("requires both the tool and the server for each MCP row", () => {
    const policy = initialPolicy()
    policy.servers = ["fixture"]
    expect(permissionResult(gate, policy).statusLabel).toBe("Allowed")
    expect(permissionResult(mcpTool, policy).statusLabel).toBe("Not selected")
    policy.tools = [mcpTool.name]
    expect(permissionResult(mcpTool, policy).statusLabel).toBe("Allowed")
    const other = { ...mcpTool, server: "other" }
    expect(permissionResult(other, policy)).toEqual({
      selected: true,
      blocked: true,
      statusLabel: "Server gate blocked",
    })
    policy.servers = []
    expect(permissionResult(mcpTool, policy).statusLabel).toBe("Server gate blocked")
    expect(policy.tools).toEqual([mcpTool.name])
    expect(() => validateReferences(policy)).not.toThrow()
  })

  it("shows one control per row and explains blocked MCP names without chat or default editors", () => {
    const saved = initialPolicy()
    saved.privateUsers = [42, 43]
    saved.pausedChatIds = [43]
    const policy = { ...saved, tools: [mcpTool.name] }
    const before = structuredClone(policy)
    const html = renderToStaticMarkup(
      createElement(
        Theme,
        {},
        createElement(ToolPermissions, {
          actor: "42",
          policy,
          saved,
          inventory,
          dirty: true,
          onChange: () => {},
        }),
      ),
    )
    expect(html.match(/role="checkbox"/g)).toHaveLength(3)
    expect(html).toContain('aria-label="Allow tool read"')
    expect(html).toContain('aria-label="Allow server fixture"')
    expect(html).toContain("Shared permissions")
    expect(html).toContain("all active chats")
    expect(html).toContain("1 pending policy change")
    expect(html).toContain("MCP server permission required: fixture")
    expect(html).toContain("Review server gate fixture")
    expect(html).toContain("bash runs as the bot user")
    expect(html).toContain("including all canvas directories")
    expect(html).toContain("anyone in an active chat can run host commands directly")
    expect(html).toContain("just_bash use the chat’s /workspace and read-only /skills")
    expect(html).toContain("Review MCP separately")
    expect(html).not.toContain("Shared defaults")
    expect(html).not.toContain("Chat 42")
    expect(html).not.toContain("Edit global limits")
    expect(html).not.toContain("Retained permission conflicts")
    expect(policy).toEqual(before)
  })
  it("filters inventory presence independently from source and capability requirements", () => {
    const current = {
      ...inventory,
      tools: ["read", "unknown-source"],
      toolAvailability: { read: { available: false, reason: "Requires credentials" } },
    }
    const policy = initialPolicy()
    const matches = (row: Parameters<typeof permissionMatches>[0], filter: PermissionFilter) =>
      permissionMatches(row, current, filter, policy, policy)
    expect(matches(read, "unavailable")).toBe(true)
    expect(matches(read, "missing")).toBe(false)
    expect(matches({ ...read, name: "unknown-source" }, "missing")).toBe(false)
    expect(matches(mcpTool, "missing")).toBe(false)
    expect(matches({ ...read, name: "stored" }, "missing")).toBe(true)
    expect(matches({ ...read, name: "stored" }, "unavailable")).toBe(false)
    expect(matches(gate, "unavailable")).toBe(false)
    expect(matches({ ...gate, name: "offline" }, "missing")).toBe(true)
    expect(matches({ ...read, name: "stored" }, "all")).toBe(true)
  })
  it("filters pending, selected, and blocked permissions without changing drafts", () => {
    const saved = initialPolicy()
    saved.tools = ["read"]
    saved.servers = ["fixture"]
    const draft = structuredClone(saved)
    draft.tools = ["read", mcpTool.name]
    draft.servers = []
    const before = structuredClone(draft)
    expect(permissionMatches(read, inventory, "selected", draft, saved)).toBe(true)
    expect(permissionMatches(read, inventory, "changed", draft, saved)).toBe(false)
    expect(permissionMatches(read, inventory, "blocked", draft, saved)).toBe(false)
    expect(permissionMatches(mcpTool, inventory, "blocked", draft, saved)).toBe(true)
    expect(permissionMatches(mcpTool, inventory, "changed", draft, saved)).toBe(true)
    expect(permissionMatches(gate, inventory, "changed", draft, saved)).toBe(true)
    expect(permissionMatches(gate, inventory, "selected", draft, saved)).toBe(false)
    expect(draft).toEqual(before)
  })
  it("applies query and status inside stable source IDs without editing the inventory", () => {
    const draft = initialPolicy()
    draft.tools = ["search"]
    draft.servers = ["github"]
    const names = ["docs", "github", "drive"]
    const data = {
      ...inventory,
      mcp: names.map((name) => ({ ...server, name, tools: ["search", "other"] })),
    }
    const groups = mcpPermissionGroups(names, data)
    const sources = new Set(["mcp:docs", "mcp:github"])
    const filter = (term: string, status: PermissionFilter) =>
      visiblePermissionGroups(groups, sources, term, status, data, draft, initialPolicy())
    expect(filter(" SEARCH ", "blocked").flatMap((g) => g.rows)).toEqual([
      { key: "tools", name: "search", server: "docs" },
    ])
    expect(filter("drive", "all")).toEqual([])
    expect(filter("", "all").map((g) => g.id)).toEqual([...sources])
    sources.clear()
    expect(filter("", "all")).toEqual(groups)
    expect(groups.map((g) => g.rows.length)).toEqual([3, 3, 3])
  })

  it("counts changed names once per list, even for a tool shown under two servers", () => {
    const saved = initialPolicy()
    saved.tools = ["read", mcpTool.name]
    const draft = { ...saved, tools: ["read"], servers: ["read"] }
    expect(permissionChangeCount(draft, saved)).toBe(2)
    expect(permissionChangeCount({ ...saved, tools: [mcpTool.name, "read"] }, saved)).toBe(0)
  })
  it.each([false, true])(
    "shows provider requirements independently of approved policy (available=%s)",
    (available) => {
      const policy = initialPolicy()
      policy.tools = ["generate_image"]
      const before = structuredClone(policy)
      const reason = available
        ? "Codex OAuth configured; image access not verified."
        : "Requires Codex OAuth <not a probe>."
      const html = renderToStaticMarkup(
        createElement(
          Theme,
          {},
          createElement(ToolPermissions, {
            actor: "42",
            policy,
            saved: policy,
            dirty: false,
            inventory: {
              ...inventory,
              tools: ["generate_image"],
              builtInTools: ["generate_image"],
              toolAvailability: { generate_image: { available, reason } },
            },
            onChange: () => {
              throw new Error("Rendering must not change policy")
            },
          }),
        ),
      )
      expect(html).toContain(available ? "Capability configured" : "Capability unavailable")
      expect(html).toContain(available ? reason : "Requires Codex OAuth &lt;not a probe&gt;.")
      expect(html).toContain("Permission alone does not install a tool")
      expect(html).toContain("Approval-only tools such as generate_image")
      expect(policy).toEqual(before)
    },
  )
  it("keeps saved and manual names visible without granting discovery results", () => {
    const saved = initialPolicy()
    saved.tools = ["manual"]
    const draft = structuredClone(saved)
    draft.tools = ["stored"]
    draft.servers = ["offline"]
    const before = structuredClone(draft)
    expect(permissionNames("tools", draft, saved, inventory)).toEqual([
      "read",
      mcpTool.name,
      "stored",
      "manual",
    ])
    expect(permissionNames("servers", draft, saved, inventory)).toEqual(["fixture", "offline"])
    expect(draft).toEqual(before)
    expect(effectivePolicy(draft).tools).toEqual(["stored"])
  })
  it("places gates first, retains missing servers, and groups tools only by explicit metadata", () => {
    const other = {
      ...inventory,
      mcp: [
        ...inventory.mcp,
        { ...server, name: "other", tools: ["other-tool", "mcp__fixture__new"] },
        { ...server, name: "empty", enabled: false, tools: [] },
      ],
    }
    const names = ["read", "mcp__fixture__new", "manual", "other-tool"]
    expect(toolPermissionGroups(names, other)).toEqual([
      { id: "built-in", label: "Built-in tools", rows: [{ key: "tools", name: "read" }] },
      { id: "unknown", label: "Unknown source", rows: [{ key: "tools", name: "manual" }] },
    ])
    const mcp = mcpPermissionGroups(["fixture", "other", "empty", "missing"], other)
    expect(mcp.map(({ connection }) => connection)).toEqual([
      "enabled",
      "enabled",
      "disabled",
      "missing",
    ])
    expect(mcp.map(({ rows }) => rows.map(({ key, name }) => `${key}:${name}`))).toEqual([
      ["servers:fixture", "tools:mcp__fixture__new"],
      ["servers:other", "tools:other-tool", "tools:mcp__fixture__new"],
      ["servers:empty"],
      ["servers:missing"],
    ])
    expect(toolPermissionGroups([], other)).toEqual([])
    expect(names).toEqual(["read", "mcp__fixture__new", "manual", "other-tool"])
  })

  it("previews only new permissions relative to the draft, including bash", () => {
    const policy = { ...initialPolicy(), tools: ["read", "edit", "write"] }
    const names = ["read", "write", "edit", "bash", "just_bash", "codemode", "find", "grep"]
    const rows = toolPermissionGroups(names, { ...inventory, builtInTools: names })[0]?.rows ?? []
    const actions = groupPermissionActions(policy, rows)
    expect(actions.additions.map(({ name }) => name)).toEqual([
      "bash",
      "just_bash",
      "codemode",
      "find",
      "grep",
    ])
    expect(policy.tools).toEqual(["read", "edit", "write"])
    expect(actions.change(true).tools).toEqual([...policy.tools, ...names.slice(3)])
  })

  it("sets or clears only the selected group, including a mixed MCP group", () => {
    const policy = initialPolicy()
    policy.tools = ["read", "other"]
    policy.servers = ["other"]
    policy.skills = ["docs"]
    policy.privateUsers = [42]
    policy.pausedChatIds = [42]
    const rows =
      mcpPermissionGroups(["fixture"], {
        ...inventory,
        mcp: [{ ...server, tools: ["read", "new", "read"] }],
      })[0]?.rows ?? []
    const before = structuredClone(policy)
    const actions = groupPermissionActions(policy, rows)
    expect(actions).toMatchObject({
      additions: [gate, { key: "tools", name: "new", server: "fixture" }],
      canSelect: true,
      canClear: true,
    })
    const selected = actions.change(true)
    expect(selected).toEqual({
      ...policy,
      tools: ["read", "other", "new"],
      servers: ["other", "fixture"],
    })
    expect(groupPermissionActions(selected, rows)).toMatchObject({
      additions: [],
      canSelect: false,
    })
    const cleared = actions.change(false)
    expect(cleared).toEqual({ ...policy, tools: ["other"], servers: ["other"] })
    expect(groupPermissionActions(cleared, rows).canClear).toBe(false)
    expect(policy).toEqual(before)
  })
  it("splits named built-in bundles from the rest of the built-in inventory", () => {
    const polymarket = ["polymarket_discovery_query", "polymarket_handle"]
    const threeScenes = ["threejs_open_canvas", "threejs_build_project", "threejs_unpublish_scene"]
    const builtInTools = ["read", ...polymarket, ...threeScenes]
    const savedOnly = "polymarket_saved_only"
    expect(
      toolPermissionGroups([...builtInTools, savedOnly], {
        ...inventory,
        builtInTools,
        builtInToolGroups: { polymarket, "three-scenes": threeScenes },
      }),
    ).toEqual([
      { id: "built-in", label: "Built-in tools", rows: [{ key: "tools", name: "read" }] },
      {
        id: "built-in:polymarket",
        label: "Polymarket",
        rows: polymarket.map((name) => ({ key: "tools", name })),
      },
      {
        id: "built-in:three-scenes",
        label: "Three.js scenes",
        rows: threeScenes.map((name) => ({ key: "tools", name })),
      },
      { id: "unknown", label: "Unknown source", rows: [{ key: "tools", name: savedOnly }] },
    ])
    expect(toolPermissionGroups(builtInTools, { ...inventory, builtInTools })).toEqual([
      {
        id: "built-in",
        label: "Built-in tools",
        rows: builtInTools.map((name) => ({ key: "tools", name })),
      },
    ])
  })

  it("does not infer source from tool prefixes or a legacy combined inventory", () => {
    expect(
      toolPermissionGroups(["mcp__missing__read", "read"], {
        ...inventory,
        builtInTools: undefined,
        mcp: [],
      }),
    ).toEqual([
      {
        id: "unknown",
        label: "Unknown source",
        rows: [
          { key: "tools", name: "mcp__missing__read" },
          { key: "tools", name: "read" },
        ],
      },
    ])
  })
  it("counts permissions independently of discovery or server availability", () => {
    const policy = initialPolicy()
    expect(permissionSummary(policy)).toBe("0 tools · 0 servers")
    policy.tools = [mcpTool.name]
    policy.servers = ["offline"]
    expect(permissionSummary(policy)).toBe("1 tool · 1 server")
    policy.tools.push("read")
    policy.servers.push("fixture")
    expect(permissionSummary(policy)).toBe("2 tools · 2 servers")
  })
  it("clearing permissions leaves approval and pause state intact", () => {
    const policy = initialPolicy()
    policy.tools = ["read"]
    policy.privateUsers = [42]
    policy.groups = [-43]
    policy.pausedChatIds = [-43]
    const cleared = groupPermissionActions(policy, [read]).change(false)
    expect(effectivePolicy(cleared).tools).toEqual([])
    expect(cleared).toEqual({ ...policy, tools: [] })
    expect(() => validateReferences(cleared)).not.toThrow()
  })
})
