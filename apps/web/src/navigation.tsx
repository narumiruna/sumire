import {
  ActivityLogIcon,
  CalendarIcon,
  ChatBubbleIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ComponentInstanceIcon,
  CubeIcon,
  ExitIcon,
  FileTextIcon,
  GitHubLogoIcon,
  HamburgerMenuIcon,
  LockClosedIcon,
  PaperPlaneIcon,
  PersonIcon,
  ReaderIcon,
  SlashIcon,
  TokensIcon,
} from "@radix-ui/react-icons"
import * as VisuallyHidden from "@radix-ui/react-visually-hidden"
import { Button, DropdownMenu, Flex, Heading, Text } from "@radix-ui/themes"
import { Fragment, useEffect, useRef, useState } from "react"
import { BrandIcon } from "./brand-icon.js"
import { type MessageKey, t } from "./i18n.js"
import { readIssuesMcpRequest } from "./issues-mcp-oauth.js"
import { LanguageSelector } from "./language-selector.js"

export const pages = [
  "Chats",
  "Durable",
  "Tool permissions",
  "Skills",
  "MCP connections",
  "Model Providers",
  "Secrets & variables",
  "GitHub mentions",
  "Telegram",
  "Slash commands",
  "Schedule",
  "Issues",
  "3D scenes",
  "Audit",
] as const
export type Page = (typeof pages)[number]

export type EditorTarget = { page: Page; selector: string }

export const pendingEditors = {
  schedule: {
    get label() {
      return t("schedule.pending")
    },
    target: { page: "Schedule", selector: "#schedule-task-input" },
  },
  access: {
    get label() {
      return t("nav.pendingAccess")
    },
    target: { page: "Chats", selector: "#access-id-input" },
  },
  githubMentionAuthor: {
    get label() {
      return t("nav.pendingGithub")
    },
    target: { page: "GitHub mentions", selector: "#github-mention-author" },
  },
  tool: {
    get label() {
      return t("nav.pendingTool")
    },
    target: { page: "Tool permissions", selector: "#tool-input" },
  },
  endpoint: {
    get label() {
      return t("nav.pendingEndpoint")
    },
    target: { page: "Model Providers", selector: "#endpoint-provider-id" },
  },
  mcpReference: {
    get label() {
      return t("nav.pendingReference")
    },
    target: { page: "MCP connections", selector: "#mcp-reference-editor" },
  },
  secret: {
    get label() {
      return t("nav.pendingSecret")
    },
    target: { page: "MCP connections", selector: "#secret-name" },
  },
} satisfies Record<string, { label: string; target: EditorTarget }>
export type PendingEditor = keyof typeof pendingEditors

/** Open native disclosures before focusing. Never read or copy field values. */
export function focusEditor(selector: string) {
  const target = document.querySelector<HTMLElement>(selector)
  if (!target) return
  if (target instanceof HTMLDetailsElement) target.open = true
  for (let parent = target.parentElement; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true
  }
  if (!target.checkVisibility()) return
  // Removing a model can disable both pickers. Keep review navigation on the visible settings section.
  const destination = target.matches(":disabled")
    ? (target.parentElement?.closest<HTMLElement>('[tabindex="-1"]') ?? target)
    : target
  destination.focus({ preventScroll: true })
  destination.scrollIntoView({ block: "center", behavior: "instant" })
}
const pageIcons = {
  Chats: ChatBubbleIcon,
  Durable: FileTextIcon,
  "Tool permissions": TokensIcon,
  Skills: ReaderIcon,
  "MCP connections": ComponentInstanceIcon,
  "Model Providers": CubeIcon,
  "Secrets & variables": LockClosedIcon,
  "GitHub mentions": GitHubLogoIcon,
  Telegram: PaperPlaneIcon,
  "Slash commands": SlashIcon,
  Schedule: CalendarIcon,
  Issues: ChatBubbleIcon,
  "3D scenes": CubeIcon,
  Audit: ActivityLogIcon,
} satisfies Record<Page, typeof ChatBubbleIcon>
export const pageTitles = {
  Chats: "nav.chats",
  Durable: "nav.durable",
  "Tool permissions": "nav.tools",
  Skills: "nav.skills",
  "MCP connections": "nav.mcp",
  "Model Providers": "nav.providers",
  "Secrets & variables": "nav.secrets",
  "GitHub mentions": "nav.github",
  Telegram: "nav.telegram",
  "Slash commands": "nav.slashCommands",
  Schedule: "nav.schedule",
  Issues: "nav.issues",
  "3D scenes": "nav.threeScenes",
  Audit: "nav.audit",
} as const satisfies Record<Page, MessageKey>
/** Translate presentation only; URL identifiers remain stable. */
export const pageLabel = (page: Page) => t(pageTitles[page])
export const pageTitle = pageLabel

const navigationOrder: readonly Page[] = [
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
const technicalDescriptions: Partial<Record<Page, MessageKey>> = {
  Durable: "nav.durableDescription",
  "MCP connections": "nav.mcpDescription",
}

export function readNavigation(url: URL) {
  const raw = url.searchParams.get("section")
  const section =
    raw === "Access"
      ? "Chats"
      : raw === "Model providers" || raw === "Defaults"
        ? "Model Providers"
        : raw === "GitHub notifications"
          ? "GitHub mentions"
          : raw
  const chat = url.searchParams.get("chat") ?? ""
  return {
    page:
      section === "Tools / MCP"
        ? "Tool permissions"
        : (pages.find((page) => page === section) ?? "Chats"),
    chat: /^-?[1-9]\d*$/.test(chat) && Number.isSafeInteger(Number(chat)) ? chat : "",
  }
}

const sectionAnchors: Record<string, Page> = {
  "#model-availability": "Model Providers",
  "#bot-model-settings": "Model Providers",
  "#default-tool-permissions": "Tool permissions",
  "#default-skills": "Skills",
  "#chat-access-management": "Chats",
  "#access-id-input": "Chats",
}

export function navigationHref(page: Page, chat: string, url = new URL(window.location.href)) {
  if (sectionAnchors[url.hash] && sectionAnchors[url.hash] !== page) url.hash = ""
  if (page !== "Durable" || url.searchParams.get("chat") !== chat) {
    for (const key of ["view", "conversationId", "scope", "taskId", "objectId"])
      url.searchParams.delete(key)
  }
  url.searchParams.set("section", page)
  if (/^-?[1-9]\d*$/.test(chat) && Number.isSafeInteger(Number(chat)))
    url.searchParams.set("chat", chat)
  else url.searchParams.delete("chat")
  return `${url.pathname}${url.search}${url.hash}`
}

export function useNavigation(ready = true, canLeave: () => boolean = () => true) {
  const guard = useRef(canLeave)
  guard.current = canLeave
  const currentHref = useRef(window.location.href)
  const [state, setState] = useState(() => {
    const url = new URL(window.location.href)
    const navigation = readNavigation(url)
    return {
      ...navigation,
      target:
        url.searchParams.get("section") === "Access"
          ? "access-id-input"
          : sectionAnchors[url.hash] === navigation.page
            ? url.hash.slice(1)
            : undefined,
    }
  })
  const targetFrame = useRef<number | undefined>(undefined)
  const hasBeenReady = useRef(ready)
  const cancelTargetFocus = () => {
    if (targetFrame.current !== undefined) cancelAnimationFrame(targetFrame.current)
    targetFrame.current = undefined
  }
  useEffect(() => {
    const restore = () => {
      // The consent hash handler checks drafts before it replaces the workspace.
      if (readIssuesMcpRequest(window.location.hash) !== null) return
      if (!guard.current()) {
        window.history.pushState(null, "", currentHref.current)
        return
      }
      currentHref.current = window.location.href
      if (targetFrame.current !== undefined) cancelAnimationFrame(targetFrame.current)
      targetFrame.current = undefined
      const url = new URL(window.location.href)
      setState({
        ...readNavigation(url),
        target: url.searchParams.get("section") === "Access" ? "access-id-input" : undefined,
      })
    }
    window.addEventListener("popstate", restore)
    return () => window.removeEventListener("popstate", restore)
  }, [])
  useEffect(() => {
    // Wait for the first destination render, but do not retain a request across session expiry.
    if (!ready) {
      if (hasBeenReady.current && state.target)
        setState((current) => ({ ...current, target: undefined }))
      return
    }
    hasBeenReady.current = true
    const target = state.target
    if (target) {
      targetFrame.current = requestAnimationFrame(() => {
        targetFrame.current = undefined
        focusEditor(`#${CSS.escape(target)}`)
        setState((current) => (current === state ? { ...current, target: undefined } : current))
      })
    }
    return () => {
      if (targetFrame.current !== undefined) cancelAnimationFrame(targetFrame.current)
      targetFrame.current = undefined
    }
  }, [ready, state])
  return {
    page: state.page,
    chat: state.chat,
    setPage: (page: Page, anchor?: string) => {
      if (page !== state.page && !guard.current()) return false
      cancelTargetFocus()
      const url = new URL(window.location.href)
      if (anchor) url.hash = anchor
      else if (sectionAnchors[url.hash]) url.hash = ""
      const href = navigationHref(page, readNavigation(url).chat, url)
      if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== href)
        window.history.pushState(null, "", href)
      currentHref.current = window.location.href
      setState((current) => ({ ...current, page, target: anchor || undefined }))
      return true
    },
    setChat: (chat: string) => {
      if (chat !== state.chat && !guard.current()) return
      cancelTargetFocus()
      const href = navigationHref(state.page, chat)
      if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== href)
        window.history.pushState(null, "", href)
      currentHref.current = window.location.href
      setState((current) => ({ ...current, chat, target: undefined }))
    },
  }
}

export function SideNavigation({
  page,
  chat,
  actor,
  onNavigate,
  account,
}: {
  page: Page
  chat: string
  actor: string
  account?: { disabled: boolean; onSignOut(): void }
  onNavigate(page: Page): void
}) {
  const [open, setOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem("sumire.admin.navigation") !== "expanded"
    } catch {
      return true
    }
  })
  const toggleNavigation = () => {
    const next = !collapsed
    setCollapsed(next)
    try {
      window.localStorage.setItem("sumire.admin.navigation", next ? "compact" : "expanded")
    } catch {
      /* Presentation works even when browser storage is unavailable. */
    }
  }
  const trigger = useRef<HTMLButtonElement>(null)
  const navigationFrame = useRef<number | undefined>(undefined)
  useEffect(
    () => () => {
      if (navigationFrame.current !== undefined) cancelAnimationFrame(navigationFrame.current)
    },
    [],
  )
  return (
    <aside className="sidebar" data-collapsed={collapsed} aria-label={t("nav.navigation")}>
      <Flex direction="column" gap="1" className="sidebar-brand">
        <Heading size="5" className="brand">
          <BrandIcon /> <span className="brand-name">Sumire</span>
        </Heading>
        <Text size="1" color="gray" className="brand-caption">
          {t("nav.administration")}
        </Text>
      </Flex>
      <Button
        ref={trigger}
        className="mobile-menu"
        variant="soft"
        aria-expanded={open}
        aria-controls="section-navigation"
        onClick={() => setOpen(!open)}
      >
        <HamburgerMenuIcon aria-hidden />
        <span className="section-trigger-label">
          {t("nav.sectionTrigger", { page: pageLabel(page) })}
        </span>
      </Button>
      <nav id="section-navigation" aria-label={t("nav.sections")} data-open={open}>
        {navigationOrder.map((item) => {
          const Icon = pageIcons[item]
          const description = technicalDescriptions[item]
          const descriptionId = `navigation-description-${item.replaceAll(" ", "-")}`
          return (
            <Fragment key={item}>
              <a
                href={navigationHref(item, chat)}
                title={pageTitle(item)}
                aria-current={page === item ? "page" : undefined}
                aria-describedby={description ? descriptionId : undefined}
                onClick={(event) => {
                  if (
                    event.button !== 0 ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  )
                    return
                  event.preventDefault()
                  if (navigationFrame.current !== undefined)
                    cancelAnimationFrame(navigationFrame.current)
                  onNavigate(item)
                  setOpen(false)
                  if (trigger.current?.checkVisibility()) trigger.current.focus()
                  else {
                    const link = event.currentTarget
                    navigationFrame.current = requestAnimationFrame(() => {
                      navigationFrame.current = undefined
                      if (!link.isConnected || link.getAttribute("aria-current") !== "page") return
                      const heading = document.getElementById("current-section-heading")
                      heading?.focus({ preventScroll: true })
                      window.scrollTo({ top: 0, behavior: "instant" })
                    })
                  }
                }}
              >
                <Icon aria-hidden />
                <span>{pageTitle(item)}</span>
              </a>
              {description && (
                <VisuallyHidden.Root id={descriptionId}>{t(description)}</VisuallyHidden.Root>
              )}
            </Fragment>
          )
        })}
        <LanguageSelector />
      </nav>
      <Button
        className="rail-toggle"
        variant="ghost"
        onClick={toggleNavigation}
        aria-label={t(collapsed ? "nav.expand" : "nav.collapse")}
        title={t(collapsed ? "nav.expand" : "nav.collapse")}
        aria-expanded={!collapsed}
        aria-controls="section-navigation"
      >
        {collapsed ? <ChevronRightIcon aria-hidden /> : <ChevronLeftIcon aria-hidden />}
      </Button>
      {account && (
        <div className="sidebar-account">
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              <Button
                variant="soft"
                className="account-trigger"
                aria-label={t("app.account")}
                disabled={account.disabled}
              >
                <PersonIcon aria-hidden className="account-trigger-icon" />
                <span className="account-trigger-identity">
                  <Text size="1" color="gray">
                    {t("nav.administrator")}
                  </Text>
                  <Text size="2" weight="medium">
                    {actor}
                  </Text>
                </span>
                <ChevronDownIcon aria-hidden className="account-trigger-chevron" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content
              align="end"
              aria-label={t("app.account")}
              className="account-menu"
            >
              <DropdownMenu.Label className="account-menu-actor">
                {t("app.actor", { actor })}
              </DropdownMenu.Label>
              <DropdownMenu.Separator />
              <DropdownMenu.Item disabled={account.disabled} onSelect={account.onSignOut}>
                <ExitIcon aria-hidden />
                {t("app.signOut")}
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        </div>
      )}
    </aside>
  )
}
