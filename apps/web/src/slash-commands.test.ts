import { commandIds, initialPolicy } from "@narumitw/sumire-policy"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it } from "vitest"
import { setLocale } from "./i18n.js"
import { SlashCommands } from "./slash-commands.js"

afterEach(() => setLocale("en"))

function render(policy = initialPolicy(), vmBackend?: "native" | "qemu", builtInTools = ["bash"]) {
  return renderToStaticMarkup(
    createElement(SlashCommands, {
      policy,
      inventory: { vmBackend, tools: ["bash", "just_bash"], builtInTools, providers: [], mcp: [] },
      onChange() {},
    }),
  )
}

describe("slash command editor", () => {
  it.each([
    ["en", "Common tasks", "Pause all commands", "Admin only"],
    ["zh-TW", "常用功能", "暫停全部指令", "限管理員"],
    ["ja", "よく使う機能", "すべてのコマンドを一時停止", "管理者のみ"],
  ] as const)("renders all switches exactly once in %s", (locale, group, pause, admin) => {
    setLocale(locale)
    const html = render()
    for (const text of [group, pause, admin]) expect(html).toContain(text)
    const switches = [...html.matchAll(/aria-label="\/(\w+)"/g)].map((match) => match[1])
    expect(switches).toEqual([
      "bash",
      "f",
      "t",
      "start",
      "help",
      "id",
      "cancel",
      "reset",
      "allow",
      "admin",
    ])
    expect(switches.toSorted()).toEqual(commandIds.toSorted())
  })

  it("counts row restrictions separately from selections and follows the tool draft", () => {
    const policy = initialPolicy()
    const unsupported = render(policy, "qemu")
    for (const text of [
      "10 of 10 selected",
      "Available: 8",
      "Needs native backend: 1",
      "Admin only: 1",
    ])
      expect(unsupported).toContain(text)
    policy.tools = []
    expect(render(policy, "native")).toContain("Needs bash permission: 1")
    policy.tools = ["bash"]
    expect(render(policy, "native")).toContain("Available: 9")
  })

  it("matches the paused row state even for commands that were not selected", () => {
    const policy = initialPolicy()
    policy.slashCommands.enabled = ["help"]
    const active = render(policy)
    expect(active).toContain("Available: 1")
    expect(active).toContain("Disabled: 9")
    expect(active).not.toContain("Admin only")
    policy.slashCommands.paused = true
    const paused = render(policy)
    expect(paused).toContain("1 of 10 selected")
    expect(paused).toContain("Available: 0")
    expect(paused).toContain("Paused: 10")
    expect(paused).not.toContain("Disabled: 9")
  })

  it("requires the built-in tool, not just a same-named tool or a historical grant", () => {
    const policy = initialPolicy()
    policy.tools = ["bash"]
    expect(render(policy)).toContain("Needs native backend")
    expect(render(policy, "qemu")).toContain("Needs native backend")
    expect(render(policy, "native", ["just_bash"])).toContain("Needs native backend")
    expect(render(policy, "native")).not.toContain("Needs ")
    policy.tools = ["just_bash"]
    expect(render(policy, "native", ["bash", "just_bash"])).toContain("Needs bash permission")
  })
})
