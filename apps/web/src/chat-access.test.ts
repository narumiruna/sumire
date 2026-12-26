import { initialPolicy, type Policy } from "@narumitw/sumire-policy"
import { Theme } from "@radix-ui/themes"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it } from "vitest"
import { ChatAccess } from "./chat-access.js"
import { setLocale } from "./i18n.js"

afterEach(() => setLocale("en"))

function render(saved: Policy, policy = saved, target = "") {
  return renderToStaticMarkup(
    createElement(
      Theme,
      {},
      createElement(ChatAccess, {
        policy,
        saved,
        target,
        active: true,
        revision: 1,
        onChange() {},
        onPending() {},
        onReview() {},
        onExpired() {},
      }),
    ),
  )
}

describe("chat access table", () => {
  it("localizes controls and keeps saved access distinct from the draft", () => {
    const saved = { ...initialPolicy(), privateUsers: [42], groups: [-100], pausedChatIds: [-100] }
    const draft = { ...saved, privateUsers: [43], pausedChatIds: [] }
    for (const [locale, title, search, range, paused, enabled, revoked, undo] of [
      [
        "en",
        "Chat access",
        "Search chats",
        "1–3 of 3",
        "Saved: Paused",
        "Draft: Enabled",
        "Draft: Revoked",
        "Undo changes for ID 42",
      ],
      [
        "zh-TW",
        "聊天存取權限",
        "搜尋聊天",
        "1–3，共 3 筆",
        "已儲存：已暫停",
        "草稿：啟用",
        "草稿：撤銷",
        "復原 ID 42 的變更",
      ],
      [
        "ja",
        "チャットアクセス",
        "チャットを検索",
        "3 件中 1–3 件",
        "保存済み：一時停止中",
        "下書き：有効",
        "下書き：承認取り消し",
        "ID 42 の変更を元に戻す",
      ],
    ] as const) {
      setLocale(locale)
      const html = render(saved, draft)
      for (const value of [title, search, range, paused, enabled, revoked])
        expect(html).toContain(value)
      expect(html).toContain(`aria-label="${undo}"`)
      expect(html).toContain('id="chat-access-management"')
      expect(html).toContain('id="access-id-input"')
      expect(html.match(/<table\b/g)).toHaveLength(1)
      expect(html.match(/scope="col"/g)).toHaveLength(4)
      expect(html.match(/scope="row"/g)).toHaveLength(3)
      expect(html.match(/role="rowheader"/g)).toHaveLength(3)
      expect(html.match(/role="cell"/g)).toHaveLength(9)
      for (const column of ["type", "status", "actions"]) {
        expect(html).toContain(`id="access-${column}"`)
        expect(html).toContain(`headers="access-chat-42 access-${column}"`)
      }
      expect(html).not.toContain('role="tab"')
    }
  })

  it("deduplicates and sorts the union of approved IDs rather than depending on observed metadata", () => {
    const saved = {
      ...initialPolicy(),
      privateUsers: [123, 2],
      groups: [-4, -123],
      pausedChatIds: [-4],
    }
    const draft = { ...saved, privateUsers: [2, 12], groups: [-4] }
    const html = render(saved, draft)
    expect([...html.matchAll(/data-chat-id="(-?\d+)"/g)].map(([, id]) => id)).toEqual([
      "-123",
      "-4",
      "2",
      "12",
      "123",
    ])
    expect(html).toContain("Saved: Not approved")
    expect(html).toContain("Saved: Paused")
    expect(html).toContain("Resume ID -4")
    expect(html).toContain("Pause ID 2")
    expect(html).toContain("Undo changes for ID -123")
    expect(html).toContain("Group or channel")
    expect(html).toContain("Private")
    expect(html).not.toContain("Configure")
  })

  it("filters by full ID before pagination, including pending revocations", () => {
    const saved = {
      ...initialPolicy(),
      privateUsers: Array.from({ length: 125 }, (_, index) => index + 1),
    }
    const draft = { ...saved, privateUsers: saved.privateUsers.filter((id) => id !== 25) }
    const page = render(saved, draft)
    expect(page.match(/scope="row"/g)).toHaveLength(20)
    expect(page).toContain("1–20 of 125")
    expect(page).not.toContain('data-chat-id="25"')
    const filtered = render(saved, draft, "25")
    expect(filtered.match(/scope="row"/g)).toHaveLength(1)
    expect(filtered).toContain('data-chat-id="25"')
    expect(filtered).toContain("Saved: Enabled")
    expect(filtered).toContain("Draft: Revoked")
    expect(render(draft, draft, "25")).not.toContain('scope="row"')
  })

  it("keeps the empty table and add control even without approvals", () => {
    const html = render(initialPolicy())
    expect(html).toContain("No approved chats")
    expect(html).toContain("Telegram ID to approve")
    expect(html).toContain("<table")
    expect(html).not.toContain('scope="row"')
  })
})
