import { commandIds, initialPolicy } from "@narumitw/sumire-policy"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it } from "vitest"
import { setLocale } from "./i18n.js"
import { SlashCommands } from "./slash-commands.js"

afterEach(() => setLocale("en"))

function render(policy = initialPolicy(), builtInTools?: string[]) {
  return renderToStaticMarkup(
    createElement(SlashCommands, {
      policy,
      inventory: { tools: ["native_bash"], builtInTools, providers: [], mcp: [] },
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

  it("requires the built-in tool, not just a same-named tool or a historical grant", () => {
    const policy = initialPolicy()
    policy.tools = ["native_bash"]
    expect(render(policy)).toContain("Needs native backend")
    expect(render(policy, ["bash"])).toContain("Needs native backend")
    expect(render(policy, ["native_bash"])).not.toContain("Needs native")
    policy.tools = []
    expect(render(policy, ["native_bash"])).toContain("Needs native_bash permission")
  })
})
