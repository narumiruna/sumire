import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { setLocale } from "./i18n.js"
import {
  focusEditor,
  navigationHref,
  type Page,
  pageLabel,
  pages,
  pageTitle,
  pageTitles,
  pendingEditors,
  readNavigation,
  SideNavigation,
} from "./navigation.js"

afterEach(() => setLocale("en"))

const taskLabels = {
  Chats: "Chats",
  Durable: "Conversation logs",
  "Tool permissions": "Tool permissions",
  Skills: "Skills",
  "MCP connections": "MCP servers",
  "Model Providers": "Providers &amp; models",
  "Secrets & variables": "Secrets &amp; variables",
  "GitHub mentions": "GitHub mentions",
  Telegram: "Telegram",
  "Slash commands": "Slash commands",
  Schedule: "Schedule",
  Issues: "Issues",
  "3D scenes": "3D scenes",
  Audit: "Audit log",
} satisfies Record<Page, string>

function renderNavigation(page: Page = "Durable") {
  vi.stubGlobal("window", {
    location: {
      href: "https://example.com/admin?section=Durable&chat=-100&view=documents&objectId=9#records",
    },
  })
  try {
    return renderToStaticMarkup(
      createElement(SideNavigation, { page, chat: "-100", actor: "Admin", onNavigate: () => {} }),
    )
  } finally {
    vi.unstubAllGlobals()
  }
}

describe("admin navigation", () => {
  it("uses task labels without changing stable page IDs or selected chat URLs", () => {
    for (const page of pages) {
      expect(pageLabel(page)).toBe(taskLabels[page].replaceAll("&amp;", "&"))
      const url = new URL(
        navigationHref(page, "-100", new URL("https://example.com/admin")),
        "https://example.com",
      )
      expect(url.searchParams.get("section")).toBe(page)
      expect(readNavigation(url)).toEqual({ page, chat: "-100" })
    }
  })

  it("has a distinct localized title for every stable page identifier", () => {
    expect(Object.keys(pageTitles)).toEqual([...pages])
    expect(new Set(Object.values(pageTitles)).size).toBe(pages.length)
    expect(pageTitle("Model Providers")).toBe("Providers & models")
    expect(pageTitle("Tool permissions")).toBe("Tool permissions")
  })

  it.each([
    ["en", "Chats", "Providers & models", "Slash commands"],
    ["zh-TW", "聊天管理", "模型供應商", "斜線指令"],
    ["ja", "チャット", "プロバイダーとモデル", "スラッシュコマンド"],
  ] as const)(
    "translates labels without changing routes in %s",
    (locale, chats, providers, commands) => {
      setLocale(locale)
      const html = renderNavigation()
      expect(pageTitle("Chats")).toBe(chats)
      expect(pageTitle("Slash commands")).toBe(commands)
      expect(html).toContain("section=Slash+commands")
      expect(pageTitle("Model Providers")).toBe(providers)
      expect(html).toContain(`<span>${chats}</span>`)
      expect(html).not.toContain("section=Defaults")
      expect(html).toContain("section=Model+Providers")
      expect(html).toContain("section=Durable")
    },
  )

  it("lists every destination once without redundant groups", () => {
    const html = renderNavigation()
    expect(html).not.toContain("navigation-group")
    const links = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)]
    const orderedPages: Page[] = [
      "Chats",
      "Durable",
      "Model Providers",
      "Tool permissions",
      "Skills",
      "MCP connections",
      "Secrets & variables",
      "GitHub mentions",
      "Telegram",
      "Slash commands",
      "Schedule",
      "Issues",
      "3D scenes",
      "Audit",
    ]
    expect(links).toHaveLength(pages.length)
    for (const [index, page] of orderedPages.entries()) {
      const link = links[index]
      expect(link?.[2]).toContain(`<span>${taskLabels[page]}</span>`)
      const href = link?.[1]?.match(/href="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&")
      const url = new URL(href ?? "", "https://example.com")
      expect(readNavigation(url)).toEqual({ page, chat: "-100" })
      expect(url.pathname).toBe("/admin")
      expect(url.hash).toBe("#records")
      expect(url.searchParams.has("objectId")).toBe(page === "Durable")
      expect(link?.[1]?.includes('aria-current="page"')).toBe(page === "Durable")
    }
  })

  it("keeps protocol and inspector details in accessible descriptions", () => {
    const html = renderNavigation()
    for (const [id, label, technicalTerm] of [
      ["Durable", "Conversation logs", "Durable Inspector"],
      ["MCP-connections", "MCP servers", "Model Context Protocol (MCP)"],
    ]) {
      const descriptionId = `navigation-description-${id}`
      const link = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].find((match) =>
        match[2]?.includes(`<span>${label}</span>`),
      )
      expect(link?.[1]).toContain(`aria-describedby="${descriptionId}"`)
      expect(link?.[2]).not.toContain(technicalTerm)
      expect(html).toContain(`id="${descriptionId}"`)
      expect(html).toContain(technicalTerm)
    }
  })

  it("defaults unknown sections and invalid chat IDs without changing policy", () => {
    expect(readNavigation(new URL("https://example.com/?section=Missing&chat=0"))).toEqual({
      page: "Chats",
      chat: "",
    })
    expect(
      readNavigation(new URL("https://example.com/?section=Access&chat=9007199254740992")),
    ).toEqual({ page: "Chats", chat: "" })
    expect(readNavigation(new URL("https://example.com/?chat=42x"))).toEqual({
      page: "Chats",
      chat: "",
    })
  })
  it("rejects noncanonical chat IDs in deep links and navigation links", () => {
    for (const chat of ["0042", "-00100", "+42", "42.0"]) {
      const url = new URL("https://example.com/?section=Chats")
      url.searchParams.set("chat", chat)
      expect(readNavigation(url)).toEqual({ page: "Chats", chat: "" })
      expect(navigationHref("Chats", chat, url)).toBe("/?section=Chats")
    }
  })
  it("keeps the chat ID for access management on legacy chat settings links", () => {
    expect(
      readNavigation(
        new URL("https://example.com/admin?section=Chats&chat=-100#chat-policy-enabled"),
      ),
    ).toEqual({ page: "Chats", chat: "-100" })
  })
  it("keeps keyboard focus on the model section when a review picker is disabled", () => {
    const section = { focus: vi.fn(), scrollIntoView: vi.fn() }
    const picker = {
      checkVisibility: () => true,
      matches: (selector: string) => selector === ":disabled",
      parentElement: { closest: () => section },
      focus: vi.fn(),
    }
    vi.stubGlobal("HTMLDetailsElement", class {})
    vi.stubGlobal("document", { querySelector: () => picker })
    try {
      focusEditor("#bot-thinking-selection")
      expect(section.focus).toHaveBeenCalledWith({ preventScroll: true })
      expect(section.scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "instant" })
      expect(picker.focus).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it("merges legacy Access links into Chats while preserving the selected chat", () => {
    const url = new URL("https://example.com/admin?section=Access&chat=-100&existing=1")
    expect(readNavigation(url)).toEqual({ page: "Chats", chat: "-100" })
    expect(navigationHref("Chats", "-100", url)).toBe("/admin?section=Chats&chat=-100&existing=1")
    const html = renderNavigation("Chats")
    expect(html).not.toContain("section=Access")
    expect(html).not.toContain("<span>Chat access</span>")
  })
  it("resumes manual approval in Chats and retains access-management anchors", () => {
    expect(pendingEditors.access.target).toEqual({ page: "Chats", selector: "#access-id-input" })
    const source = new URL("https://example.com/admin?section=Chats&chat=42#chat-access-management")
    expect(navigationHref("Chats", "42", new URL(source))).toContain("#chat-access-management")
    expect(navigationHref("Model Providers", "42", new URL(source))).not.toContain("#")
  })
  it("maps legacy Tools / MCP links to tool permissions", () => {
    expect(readNavigation(new URL("https://example.com/?section=Tools+%2F+MCP&chat=42"))).toEqual({
      page: "Tool permissions",
      chat: "42",
    })
    expect(readNavigation(new URL("https://example.com/?section=MCP+connections"))).toEqual({
      page: "MCP connections",
      chat: "",
    })
  })
  it("opens legacy GitHub notifications links as GitHub mentions", () => {
    expect(
      readNavigation(new URL("https://example.com/?section=GitHub+notifications&chat=42")),
    ).toEqual({
      page: "GitHub mentions",
      chat: "42",
    })
    expect(readNavigation(new URL("https://example.com/?section=GitHub+mentions"))).toEqual({
      page: "GitHub mentions",
      chat: "",
    })
  })
  it("accepts the normalized provider label while retaining old links", () => {
    expect(
      readNavigation(
        new URL("https://example.com/?section=Defaults&chat=42#default-model-selection"),
      ),
    ).toEqual({ page: "Model Providers", chat: "42" })
    expect(readNavigation(new URL("https://example.com/?section=Model+providers"))).toEqual({
      page: "Model Providers",
      chat: "",
    })
  })
  it("accepts supported sections and exact, non-zero chat IDs", () => {
    expect(
      readNavigation(new URL("https://example.com/?section=Model%20Providers&chat=-100")),
    ).toEqual({ page: "Model Providers", chat: "-100" })
  })
  it("preserves chat-scoped Durable deep links but clears stale object context on chat or page changes", () => {
    const href =
      "https://example.com/?section=Durable&chat=-100&view=documents&scope=task&conversationId=7&taskId=8&objectId=9"
    expect(readNavigation(new URL(href))).toEqual({ page: "Durable", chat: "-100" })
    expect(navigationHref("Durable", "-100", new URL(href))).toContain("objectId=9")
    expect(navigationHref("Durable", "42", new URL(href))).toBe("/?section=Durable&chat=42")
    expect(navigationHref("Chats", "-100", new URL(href))).toBe("/?section=Chats&chat=-100")
  })
  it("preserves all same-chat inspector fields but clears every old-chat field on selection", () => {
    const source = new URL(
      "https://example.com/admin?section=Durable&chat=-9001&view=documents&scope=task&conversationId=7&taskId=8&objectId=9&existing=1#details",
    )
    const same = new URL(navigationHref("Durable", "-9001", new URL(source)), source)
    for (const key of ["view", "scope", "conversationId", "taskId", "objectId"])
      expect(same.searchParams.get(key)).toBe(source.searchParams.get(key))
    const changed = new URL(navigationHref("Durable", "-9002", new URL(source)), source)
    expect(readNavigation(changed)).toEqual({ page: "Durable", chat: "-9002" })
    for (const key of ["view", "scope", "conversationId", "taskId", "objectId"])
      expect(changed.searchParams.has(key)).toBe(false)
    expect(changed.pathname).toBe("/admin")
    expect(changed.searchParams.get("existing")).toBe("1")
    expect(changed.hash).toBe("#details")
  })
  it("accepts safe complete IDs at both numeric limits", () => {
    for (const chat of ["9007199254740991", "-9007199254740991"]) {
      const url = new URL(`https://example.com/admin?section=Durable&chat=${chat}`)
      expect(readNavigation(url)).toEqual({ page: "Durable", chat })
      expect(navigationHref("Chats", chat, url)).toBe(`/admin?section=Chats&chat=${chat}`)
    }
  })
  it("removes known section targets only when their destination changes", () => {
    for (const [page, anchor] of [
      ["Model Providers", "model-availability"],
      ["Model Providers", "bot-model-settings"],
      ["Chats", "access-id-input"],
      ["Tool permissions", "default-tool-permissions"],
    ] as const) {
      const source = new URL(
        `https://example.com/admin?section=${encodeURIComponent(page)}&chat=42&existing=1#${anchor}`,
      )
      const same = new URL(navigationHref(page, "42", new URL(source)), source)
      expect(same.hash).toBe(`#${anchor}`)
      const changed = new URL(navigationHref("Skills", "42", new URL(source)), source)
      expect(changed.hash).toBe("")
      expect(changed.searchParams.get("existing")).toBe("1")
      expect(changed.searchParams.get("chat")).toBe("42")
    }
  })
  it("creates compatible same-path section links while retaining other URL state", () => {
    expect(
      navigationHref("Tool permissions", "42", new URL("https://example.com/?existing=1")),
    ).toBe("/?existing=1&section=Tool+permissions&chat=42")
    expect(navigationHref("Chats", "", new URL("https://example.com/?chat=42"))).toBe(
      "/?section=Chats",
    )
  })
})
