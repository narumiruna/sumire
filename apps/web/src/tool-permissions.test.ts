import {
  effectivePolicy,
  inherited,
  initialPolicy,
  validateReferences,
} from "@narumitw/sumire-policy"
import { Theme } from "@radix-ui/themes"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it } from "vitest"
import type { Inventory } from "./api.js"
import { setLocale } from "./i18n.js"
import {
  defaultPermissionSummary,
  groupPermissionActions,
  mcpPermissionGroups,
  permissionChangeCounts,
  permissionConflicts,
  permissionMatches,
  permissionNames,
  permissionResult,
  ToolPermissions,
  toolPermissionGroups,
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

describe("tool permission presentation and existing policy rules", () => {
  it.each([
    ["zh-TW", "全域無法使用", "共用預設值", "全域政策", "內建工具"],
    ["ja", "全体で利用不可", "共通の既定値", "全体ポリシー", "組み込みツール"],
  ] as const)(
    "localizes %s labels and preserves permission discriminants",
    (locale, statusLabel, sourceLabel, blockingLabel, builtIn) => {
      setLocale(locale)
      const policy = initialPolicy()
      policy.defaults.tools = ["read"]
      expect(permissionResult("tools", "read", policy, inventory)).toMatchObject({
        status: "Unavailable globally",
        source: "Shared defaults",
        blocking: "Global policy",
        statusLabel,
        sourceLabel,
        blockingLabel,
      })
      expect(toolPermissionGroups(["read"], inventory)[0]?.label).toBe(builtIn)
      expect(defaultPermissionSummary(policy)).not.toContain("within global permission")
      policy.tools = ["read"]
      expect(permissionResult("tools", "read", policy, inventory)).toMatchObject({
        status: "Allowed",
        blocking: null,
        blockingLabel: null,
      })
      expect(policy.defaults.tools).toEqual(["read"])
    },
  )
  it("traces configured selection, effective denial, and server/global blocking sources", () => {
    const policy = initialPolicy()
    const name = "mcp__fixture__new"
    policy.tools = [name]
    policy.defaults.tools = [name]
    expect(permissionResult("tools", name, policy, inventory)).toMatchObject({
      selected: true,
      source: "Shared defaults",
      status: "Server gate blocked",
      blocking: "MCP server permission: fixture",
    })
    policy.servers = ["fixture"]
    policy.defaults.servers = ["fixture"]
    expect(permissionResult("tools", name, policy, inventory).status).toBe("Allowed")
    policy.chats["42"] = { ...inherited, enabled: true, tools: [] }
    expect(
      permissionResult("tools", name, policy, inventory, {
        selection: policy.chats["42"],
        effective: effectivePolicy(policy, 42),
      }),
    ).toMatchObject({
      selected: false,
      source: "Chat override",
      status: "Not selected",
      blocking: "Chat override",
    })
    policy.tools = []
    expect(permissionResult("tools", name, policy, inventory).blocking).toBe("Global policy")
    expect(policy.defaults.tools).toEqual([name])
  })
  it("reports all retained conflict names and scopes independently of filtering and expansion", () => {
    const policy = initialPolicy()
    policy.defaults.tools = ["read"]
    policy.chats["42"] = { ...inherited, enabled: true, tools: ["read"], servers: ["fixture"] }
    policy.chats["43"] = { ...inherited, enabled: true, tools: [] }
    const before = structuredClone(policy)
    expect(permissionConflicts(policy)).toEqual([
      { key: "tools", name: "read", defaults: true, chats: ["42"] },
      { key: "servers", name: "fixture", defaults: false, chats: ["42"] },
    ])
    expect(permissionMatches("tools", "read", inventory, "missing", policy)).toBe(false)
    expect(() => validateReferences(policy)).toThrow(
      "Defaults: tools selection exceeds global availability: read",
    )
    expect(policy).toEqual(before)
    const html = renderToStaticMarkup(
      createElement(
        Theme,
        {},
        createElement(ToolPermissions, {
          actor: "42",
          selectedChat: "42",
          policy,
          saved: policy,
          inventory,
          dirty: false,
          defaultContext: false,
          onChange: () => {},
          onChat: () => {},
        }),
      ),
    )
    expect(html).toContain("Global policy")
    expect(html).toContain("Shared defaults")
    expect(html).toContain("Chat 42")
    expect(html).toContain("Retained permission conflicts")
    expect(html).toContain("2 tool/server names")
    expect(html).toContain("Review global permission for read")
    expect(html).toContain("Review chat 42")
    expect(html).toContain("process-readable credentials")
  })
  it("filters inventory presence independently from source and capability requirements", () => {
    const current = {
      ...inventory,
      tools: ["read", "unknown-source"],
      toolAvailability: { read: { available: false, reason: "Requires credentials" } },
    }
    expect(permissionMatches("tools", "read", current, "unavailable")).toBe(true)
    expect(permissionMatches("tools", "read", current, "missing")).toBe(false)
    expect(permissionMatches("tools", "unknown-source", current, "missing")).toBe(false)
    expect(permissionMatches("tools", "mcp__fixture__new", current, "missing")).toBe(false)
    expect(permissionMatches("tools", "stored", current, "missing")).toBe(true)
    expect(permissionMatches("tools", "stored", current, "unavailable")).toBe(false)
    expect(permissionMatches("servers", "fixture", current, "unavailable")).toBe(false)
    expect(permissionMatches("servers", "offline", current, "missing")).toBe(true)
    expect(permissionMatches("tools", "stored", current, "all")).toBe(true)
  })
  it("filters pending, selected, and blocked permissions without changing drafts", () => {
    const saved = initialPolicy()
    saved.tools = ["read", "mcp__fixture__new"]
    const draft = structuredClone(saved)
    draft.defaults.tools = ["read", "mcp__fixture__new"]
    const before = structuredClone(draft)
    expect(permissionMatches("tools", "read", inventory, "selected", draft, saved)).toBe(true)
    expect(permissionMatches("tools", "read", inventory, "changed", draft, saved)).toBe(true)
    expect(permissionMatches("tools", "read", inventory, "blocked", draft, saved)).toBe(false)
    expect(
      permissionMatches("tools", "mcp__fixture__new", inventory, "blocked", draft, saved),
    ).toBe(true)
    expect(draft).toEqual(before)
  })
  it("counts unique names per scope even when two servers report the same tool", () => {
    const saved = initialPolicy()
    saved.tools = ["read", "mcp__fixture__new"]
    saved.defaults.tools = [...saved.tools]
    const policy = structuredClone(saved)
    policy.tools = ["read"]
    policy.defaults.tools = ["mcp__fixture__new"]
    const current = { ...inventory, mcp: [server, { ...server, name: "second" }] }
    expect(permissionChangeCounts(policy, saved, current)).toEqual({ global: 1, defaults: 1 })
  })
  it.each([false, true])(
    "shows provider requirements independently of approved policy (available=%s)",
    (available) => {
      const policy = initialPolicy()
      policy.tools = ["generate_image"]
      policy.defaults.tools = ["generate_image"]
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
            defaultContext: false,
            inventory: {
              ...inventory,
              tools: ["generate_image"],
              builtInTools: ["generate_image"],
              toolAvailability: { generate_image: { available, reason } },
            },
            onChange: () => {
              throw new Error("Rendering must not change policy")
            },
            onChat: () => {},
          }),
        ),
      )
      expect(html).toContain(available ? "Capability configured" : "Capability unavailable")
      expect(html).toContain(available ? reason : "Requires Codex OAuth &lt;not a probe&gt;.")
      expect(html).toContain("Global permission alone does not install a tool")
      expect(html).toContain("Approval-only tools such as generate_image")
      expect(policy).toEqual(before)
    },
  )
  it("keeps saved, undiscovered, default, and explicit override names visible without granting discovery results", () => {
    const saved = initialPolicy()
    saved.tools = ["manual"]
    const draft = structuredClone(saved)
    draft.tools = []
    draft.defaults.tools = ["stored"]
    draft.chats["42"] = { ...inherited, enabled: true, tools: ["override"], servers: ["offline"] }
    const before = structuredClone(draft)
    expect(permissionNames("tools", draft, saved, inventory)).toEqual([
      "read",
      "mcp__fixture__new",
      "manual",
      "stored",
      "override",
    ])
    expect(permissionNames("servers", draft, saved, inventory)).toEqual(["fixture", "offline"])
    expect(draft).toEqual(before)
    expect(effectivePolicy(draft, 42).tools).toEqual([])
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

  it("sets or clears only the selected group and scope, including a mixed MCP group", () => {
    const policy = initialPolicy()
    policy.tools = ["read", "other"]
    policy.servers = ["fixture", "other"]
    policy.defaults.tools = ["retained", "other"]
    policy.defaults.servers = ["other"]
    policy.chats["42"] = { ...inherited, enabled: true, tools: ["read"] }
    const rows =
      mcpPermissionGroups(["fixture"], {
        ...inventory,
        mcp: [{ ...server, tools: ["read", "retained", "blocked"] }],
      })[0]?.rows ?? []
    const before = structuredClone(policy)
    const defaults = groupPermissionActions(policy, rows, "defaults")
    expect(defaults).toMatchObject({ canSelect: true, canClear: true })
    expect(defaults.change(true)).toEqual({
      ...policy,
      defaults: {
        ...policy.defaults,
        tools: ["retained", "other", "read"],
        servers: ["other", "fixture"],
      },
    })
    expect(defaults.change(false)).toEqual({
      ...policy,
      defaults: { ...policy.defaults, tools: ["other"] },
    })
    const global = groupPermissionActions(policy, rows, "global")
    expect(global.change(true)).toEqual({
      ...policy,
      tools: ["read", "other", "retained", "blocked"],
    })
    expect(global.change(false)).toEqual({ ...policy, tools: ["other"], servers: ["other"] })
    expect(policy).toEqual(before)
  })
  it("splits named built-in bundles from the rest of the built-in inventory", () => {
    const polymarket = ["polymarket_discovery_query", "polymarket_handle"]
    const threeScenes = ["create_three_scene", "read_three_scene"]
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
  it("counts only inherited default selections within the global ceiling", () => {
    const policy = initialPolicy()
    policy.tools = ["read", "bash"]
    policy.defaults.tools = ["read", "blocked"]
    policy.servers = ["fixture"]
    policy.defaults.servers = ["fixture", "offline"]
    expect(defaultPermissionSummary(policy)).toBe(
      "1 default tool name within global permission · 1 default MCP server gate within global permission",
    )
  })
  it("uses plural permission names for zero and multiple defaults", () => {
    const policy = initialPolicy()
    policy.tools = []
    policy.defaults.tools = []
    policy.servers = []
    policy.defaults.servers = []
    expect(defaultPermissionSummary(policy)).toBe(
      "0 default tool names within global permission · 0 default MCP server gates within global permission",
    )
    policy.tools = ["read", "bash"]
    policy.defaults.tools = ["read", "bash"]
    policy.servers = ["first", "second"]
    policy.defaults.servers = ["first", "second"]
    expect(defaultPermissionSummary(policy)).toBe(
      "2 default tool names within global permission · 2 default MCP server gates within global permission",
    )
  })
  it("preserves explicit empty overrides and global restrictions; reference conflicts require explicit resolution", () => {
    const policy = initialPolicy()
    policy.tools = ["read"]
    policy.defaults.tools = ["read"]
    policy.chats["42"] = { ...inherited, enabled: true, tools: [] }
    policy.chats["43"] = { ...inherited, enabled: true, tools: ["read"] }
    expect(effectivePolicy(policy, 42).tools).toEqual([])
    policy.defaults.tools = []
    expect(effectivePolicy(policy, 43).tools).toEqual(["read"])
    policy.tools = []
    expect(effectivePolicy(policy, 43).tools).toEqual([])
    expect(policy.chats["43"].tools).toEqual(["read"])
    expect(() => validateReferences(policy)).toThrow(
      "Chats → 43: tools selection exceeds global availability",
    )
    policy.chats["43"].tools = []
    expect(() => validateReferences(policy)).not.toThrow()
  })
})
