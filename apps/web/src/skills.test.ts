import { initialPolicy } from "@narumitw/sumire-policy"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Inventory, Policy } from "./api.js"
import { setLocale } from "./i18n.js"
import { Skills, skillNames, skillPurpose } from "./skills.js"

const inventory: Inventory = {
  tools: [],
  providers: [],
  mcp: [],
  skills: [
    { name: "loaded", description: "Read a document. Check its sources." },
    { name: "unselected", description: "<script>untrusted</script>" },
  ],
}

function markup(policy: Policy, current = inventory, saved = policy) {
  const before = structuredClone(policy)
  const onChange = vi.fn()
  const html = renderToStaticMarkup(
    createElement(Skills, { policy, saved, inventory: current, onChange }),
  )
  expect(onChange).not.toHaveBeenCalled()
  expect(policy).toEqual(before)
  return html
}

afterEach(() => setLocale("en"))

describe("skills workspace", () => {
  it.each([
    ["zh-TW", "搜尋技能", "未載入", "啟用技能 技能名稱", "已啟用"],
    ["ja", "スキルを検索", "未読み込み", "スキル 技能名稱 を有効にする", "有効"],
  ] as const)(
    "localizes skill controls in %s and preserves external names and descriptions",
    (locale, search, missing, enable, enabled) => {
      setLocale(locale)
      const policy = initialPolicy()
      policy.skills = ["技能名稱", "missing"]
      const html = markup(policy, {
        ...inventory,
        skills: [{ name: "技能名稱", description: "外部說明。Do not translate this description." }],
      })
      expect(html).toContain(search)
      expect(html).toContain("/skills")
      expect(html).toContain(missing)
      expect(html).toContain(`aria-label="${enable}"`)
      expect(html).toContain(`>${enabled}<`)
      expect(html).toContain("外部說明。Do not translate this description.")
      expect(html).not.toContain("No description available")
      expect(html.match(/role="checkbox"/g)).toHaveLength(2)
    },
  )

  it("retains loaded, removed and draft names without duplicate controls", () => {
    const saved = initialPolicy()
    saved.skills = ["removed", "loaded"]
    const draft = initialPolicy()
    draft.skills = ["draft", "loaded"]
    expect(skillNames(draft, saved, inventory)).toEqual([
      "draft",
      "loaded",
      "removed",
      "unselected",
    ])
    const html = markup(draft, inventory, saved)
    expect(html.match(/role="checkbox"/g)).toHaveLength(4)
    expect(html.match(/Pending change/g)).toHaveLength(2)
    expect(html).toContain('aria-label="Enable skill removed"')
    expect(html).toContain(">Disabled<")
    expect(html).toContain(">Enabled<")
  })

  it("keeps missing selections editable and renders external descriptions as text", () => {
    const policy = initialPolicy()
    policy.skills = ["missing"]
    policy.privateUsers = [42, 43]
    policy.pausedChatIds = [43]
    const html = markup(policy)
    expect(html).toContain("Not loaded")
    expect(html).toContain('aria-label="Enable skill missing"')
    expect(html).toContain("&lt;script&gt;untrusted&lt;/script&gt;")
    expect(html).not.toContain("<script>")
    expect(html).not.toContain("Chat 43")
    expect(html).not.toContain("Default chat selection")
    expect(html).not.toContain("Use by default")
  })

  it("bounds the purpose and keeps complete text in details", () => {
    expect(skillPurpose("First purpose. Full instructions follow.")).toEqual({
      summary: "First purpose.",
      shortened: true,
    })
    expect(skillPurpose("long ".repeat(100)).summary).toHaveLength(140)
    const html = markup(initialPolicy())
    expect(html).toContain('id="default-skills"')
    expect(html).toContain("Installation instructions")
    expect(html).not.toContain("Show skill setup instructions")
    expect(html).toContain(">Read a document.<")
    expect(html).toContain(">Read a document. Check its sources.<")
    expect(html.match(/Full description/g)).toHaveLength(1)
    expect(html).toContain("read their files under /skills but cannot change them")
    expect(html).toContain("Enabling a skill does not grant tool access")
    expect(html).toContain("all active chats")
  })

  it("offers no disclosure for complete, blank or missing descriptions", () => {
    const policy = initialPolicy()
    policy.skills = ["missing"]
    const html = markup(policy, {
      ...inventory,
      skills: [
        { name: "notes", description: "  Extract   decisions\nfrom transcripts.  " },
        { name: "limit", description: "a".repeat(140) },
        { name: "empty", description: "  " },
      ],
    })
    expect(html).toContain(">Extract decisions from transcripts.<")
    expect(html).toContain("a".repeat(140))
    expect(html).toContain("No description available.")
    expect(html).toContain("Not in the loaded inventory.")
    expect(html).not.toContain("Full description")
    expect(html).not.toContain("summary-description")
  })

  it("keeps the original text available beyond the length limit", () => {
    const description = "x".repeat(141)
    const html = markup(initialPolicy(), {
      ...inventory,
      skills: [{ name: "long", description }],
    })
    expect(html).toContain(`>${"x".repeat(139)}…<`)
    expect(html).toContain("Full description")
    expect(html).toContain(`>${description}<`)
  })

  it("distinguishes an empty inventory from unavailable metadata without granting tools", () => {
    const policy = initialPolicy()
    expect(markup(policy, { ...inventory, skills: [] })).toContain("No skills loaded or selected.")
    const html = markup(policy, { ...inventory, skills: undefined })
    expect(html).toContain("Skill inventory unavailable")
    expect(html).toContain("No retained skill selections.")
    policy.skills = ["offline"]
    const missing = markup(policy, { ...inventory, skills: undefined })
    expect(missing).toContain("Loaded state unknown.")
    expect(missing).not.toContain("Full description")
    expect(missing).not.toContain("Not loaded")
    expect(policy.tools).toEqual([])
  })
})
