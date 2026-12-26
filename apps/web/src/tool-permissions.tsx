import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CubeIcon,
  MagnifyingGlassIcon,
  StackIcon,
  ViewGridIcon,
} from "@radix-ui/react-icons"
import {
  Badge,
  Button,
  Checkbox,
  Code,
  DataList,
  Flex,
  Heading,
  Text,
  TextField,
} from "@radix-ui/themes"
import { type ReactNode, useContext, useEffect, useId, useRef, useState } from "react"
import type { Inventory, Policy } from "./api.js"
import { type MessageKey, t } from "./i18n.js"
import { SectionActive, SectionSelect as Select } from "./sections.js"
import { countText } from "./status-text.js"
import { Panel, Prose, StatusLabel } from "./surfaces.js"

export function permissionSummary(policy: Policy) {
  return t("permissions.summary", {
    tools: countText(policy.tools.length, "tool"),
    servers: countText(policy.servers.length, "server"),
  })
}

export function permissionNames(
  key: "tools" | "servers",
  policy: Policy,
  saved: Policy,
  inventory: Inventory,
) {
  return [
    ...new Set([
      ...(key === "tools"
        ? [...inventory.tools, ...inventory.mcp.flatMap((m) => m.tools)]
        : inventory.mcp.map((m) => m.name)),
      ...policy[key],
      ...saved[key],
    ]),
  ]
}

type PermissionKind = "tools" | "servers"
type PermissionRow = { key: PermissionKind; name: string; server?: string }

// A tool name can appear under multiple servers. Each row needs its own server permission.
export function permissionResult({ key, name, server }: PermissionRow, policy: Policy) {
  const selected = policy[key].includes(name)
  const blocked = selected && server !== undefined && !policy.servers.includes(server)
  return {
    selected,
    blocked,
    statusLabel: t(
      !selected
        ? "permissions.notSelected"
        : blocked
          ? "permissions.serverBlocked"
          : "permissions.allowed",
    ),
  }
}

export type PermissionFilter =
  "all" | "missing" | "unavailable" | "selected" | "blocked" | "changed"

export function permissionMatches(
  row: PermissionRow,
  inventory: Inventory,
  filter: PermissionFilter,
  policy: Policy,
  saved: Policy,
) {
  const { key, name } = row
  if (filter === "all") return true
  if (filter === "selected") return policy[key].includes(name)
  if (filter === "changed") return policy[key].includes(name) !== saved[key].includes(name)
  if (filter === "blocked") return permissionResult(row, policy).blocked
  if (filter === "unavailable")
    return key === "tools" && inventory.toolAvailability?.[name]?.available === false
  return key === "tools"
    ? !inventory.tools.includes(name) && row.server === undefined
    : !inventory.mcp.some((server) => server.name === name)
}

export function permissionChangeCount(policy: Policy, saved: Policy) {
  let count = 0
  for (const key of ["tools", "servers"] as const) {
    const before = new Set(saved[key])
    const after = new Set(policy[key])
    for (const name of before) if (!after.has(name)) count++
    for (const name of after) if (!before.has(name)) count++
  }
  return count
}

type PermissionGroupData = {
  id: string
  label: string
  rows: PermissionRow[]
  connection?: "enabled" | "disabled" | "missing"
}

const toolRow = (name: string): PermissionRow => ({ key: "tools", name })

export function toolPermissionGroups(names: string[], inventory: Inventory): PermissionGroupData[] {
  const builtIns = new Set(inventory.builtInTools)
  const polymarket = new Set(inventory.builtInToolGroups?.polymarket)
  const threeScenes = new Set(inventory.builtInToolGroups?.["three-scenes"])
  const known = new Set([...builtIns, ...inventory.mcp.flatMap((server) => server.tools)])
  return [
    {
      id: "built-in",
      label: t("permissions.builtIn"),
      names: names.filter(
        (name) => builtIns.has(name) && !polymarket.has(name) && !threeScenes.has(name),
      ),
    },
    {
      id: "built-in:polymarket",
      label: "Polymarket",
      names: names.filter((name) => builtIns.has(name) && polymarket.has(name)),
    },
    {
      id: "built-in:three-scenes",
      label: t("permissions.threeScenes"),
      names: names.filter((name) => builtIns.has(name) && threeScenes.has(name)),
    },
    {
      id: "unknown",
      label: t("permissions.unknownSource"),
      names: names.filter((name) => !known.has(name)),
    },
  ]
    .filter((group) => group.names.length > 0)
    .map(({ id, label, names }) => ({ id, label, rows: names.map(toolRow) }))
}

export function mcpPermissionGroups(names: string[], inventory: Inventory): PermissionGroupData[] {
  const servers = new Map(inventory.mcp.map((server) => [server.name, server]))
  return names.map((name) => {
    const server = servers.get(name)
    return {
      id: `mcp:${name}`,
      label: `MCP: ${name}`,
      rows: [
        { key: "servers", name },
        ...[...new Set(server?.tools)].map((tool) => ({ ...toolRow(tool), server: name })),
      ],
      connection: !server ? "missing" : server.enabled === false ? "disabled" : "enabled",
    }
  })
}

export function groupPermissionActions(policy: Policy, rows: PermissionRow[]) {
  const additions = rows.filter(({ key, name }) => !policy[key].includes(name))
  return {
    additions,
    canSelect: additions.length > 0,
    canClear: additions.length < rows.length,
    change(checked: boolean): Policy {
      const tools = new Set(policy.tools)
      const servers = new Set(policy.servers)
      for (const { key, name } of checked ? additions : rows) {
        const names = key === "tools" ? tools : servers
        if (checked) names.add(name)
        else names.delete(name)
      }
      return { ...policy, tools: [...tools], servers: [...servers] }
    },
  }
}

export function expansionStorageKey(actor: string) {
  return `sumire:tool-permissions:expanded:v1:${encodeURIComponent(actor)}`
}

function readExpansion(actor: string): string[] | undefined {
  try {
    const raw = localStorage.getItem(expansionStorageKey(actor))
    if (raw === null) return undefined
    const stored: unknown = JSON.parse(raw)
    return Array.isArray(stored)
      ? stored.filter((id): id is string => typeof id === "string")
      : undefined
  } catch {
    return undefined
  }
}

export function visiblePermissionGroups(
  groups: PermissionGroupData[],
  sources: ReadonlySet<string>,
  query: string,
  filter: PermissionFilter,
  inventory: Inventory,
  policy: Policy,
  saved: Policy,
) {
  const term = query.trim().toLowerCase()
  const scoped = sources.size ? groups.filter(({ id }) => sources.has(id)) : groups
  if (!term && filter === "all") return scoped
  return scoped
    .map((group) => ({
      ...group,
      rows: group.rows.filter(
        (row) =>
          `${row.name} ${group.label}`.toLowerCase().includes(term) &&
          permissionMatches(row, inventory, filter, policy, saved),
      ),
    }))
    .filter(({ rows }) => rows.length > 0)
}

const builtInHelp = new Map<string, MessageKey>([
  ["read", "permissions.readHelp"],
  ["native_read", "permissions.readHelp"],
  ["write", "permissions.writeHelp"],
  ["native_write", "permissions.writeHelp"],
  ["edit", "permissions.editHelp"],
  ["native_edit", "permissions.editHelp"],
  ["bash", "permissions.commandHelp"],
  ["native_bash", "permissions.offlineHelp"],
  ["just_bash", "permissions.offlineHelp"],
  ["just-bash", "permissions.offlineHelp"],
  ["codemode", "permissions.codeHelp"],
  ["read_url_content", "permissions.urlHelp"],
  ["read_chat_attachment", "permissions.attachmentHelp"],
  ["generate_image", "permissions.imageHelp"],
  ["update_progress", "permissions.progressHelp"],
])

function toolCount(group: PermissionGroupData) {
  return group.rows.filter(({ key }) => key === "tools").length
}

function SourceDirectory({
  groups,
  sources,
  total,
  onSelect,
  onClose,
}: {
  groups: PermissionGroupData[]
  sources: ReadonlySet<string>
  total: number
  onSelect(sources: Set<string>): void
  onClose?: () => void
}) {
  function source(label: string, count: number, Icon: typeof CubeIcon, id?: string) {
    const selected = id ? sources.has(id) : !sources.size
    return (
      <button
        key={id}
        type="button"
        aria-label={label}
        aria-description={countText(count, "tool")}
        aria-pressed={selected}
        onClick={() => {
          const next = new Set(sources)
          if (!id) next.clear()
          else if (selected) next.delete(id)
          else next.add(id)
          onSelect(next)
        }}
      >
        <Icon aria-hidden="true" />
        <span>{label}</span>
        <span className="source-count">{count}</span>
        {selected && <CheckIcon aria-hidden="true" />}
      </button>
    )
  }
  return (
    <>
      <div className="source-heading">
        <strong>{t("permissions.sources")}</strong>
        <span>{t("permissions.multiSelect")}</span>
      </div>
      <div className="source-options">
        {source(t("permissions.allSources"), total, ViewGridIcon)}
        {groups.map((group) =>
          source(group.label, toolCount(group), group.connection ? StackIcon : CubeIcon, group.id),
        )}
      </div>
      {onClose && <Button onClick={onClose}>{t("permissions.showResults")}</Button>}
    </>
  )
}

function PermissionGroup({
  group,
  expanded,
  policy,
  onChange,
  onToggle,
  children,
}: {
  group: PermissionGroupData
  expanded: boolean
  policy: Policy
  onChange(policy: Policy): void
  onToggle?(): void
  children: ReactNode
}) {
  const id = useId()
  const actions = groupPermissionActions(policy, group.rows)
  const count = countText(toolCount(group), "tool")
  const active = useContext(SectionActive)
  const toggle = useRef<HTMLButtonElement>(null)
  const allow = useRef<HTMLButtonElement>(null)
  const previewTitle = useRef<HTMLHeadingElement>(null)
  // A change to the draft invalidates the set of names being reviewed.
  const [reviewing, setReviewing] = useState<Policy>()
  const preview = reviewing === policy && active && expanded && !!onToggle
  useEffect(() => {
    if (preview) previewTitle.current?.focus()
    else setReviewing(undefined)
  }, [preview])
  return (
    <section className="permission-group" aria-label={group.label}>
      <div className="permission-group-heading">
        <Heading as="h4" size="2">
          {onToggle ? (
            <button
              type="button"
              className="permission-group-toggle"
              ref={toggle}
              aria-expanded={expanded}
              aria-controls={id}
              onClick={onToggle}
            >
              {expanded ? (
                <ChevronDownIcon aria-hidden="true" />
              ) : (
                <ChevronRightIcon aria-hidden="true" />
              )}
              <strong>{group.label} ·</strong> <span>{count}</span>
            </button>
          ) : (
            <>
              {group.label} · {count}
            </>
          )}
        </Heading>
        {group.connection && (
          <span>
            {t(
              group.connection === "missing"
                ? "permissions.notInventory"
                : group.connection === "disabled"
                  ? "permissions.connectionDisabled"
                  : "permissions.connectionEnabled",
            )}
          </span>
        )}
        {expanded && onToggle && (
          <Flex
            className="permission-group-actions"
            role="group"
            aria-label={t("permissions.groupActions", { name: group.label })}
          >
            <button
              type="button"
              ref={allow}
              disabled={!actions.canSelect}
              aria-expanded={preview}
              aria-controls={preview ? `${id}-preview` : undefined}
              onClick={() => setReviewing(preview ? undefined : policy)}
            >
              {t("permissions.groupAllow")}
            </button>
            <button
              type="button"
              disabled={!actions.canClear}
              onClick={() => onChange(actions.change(false))}
            >
              {t("permissions.groupClear")}
            </button>
          </Flex>
        )}
      </div>
      <div id={id} hidden={!expanded}>
        {preview && (
          <fieldset id={`${id}-preview`} className="permission-group-preview">
            <legend>
              <Heading as="h5" size="2" tabIndex={-1} ref={previewTitle}>
                {t("permissions.groupPreview", { count: actions.additions.length })}
              </Heading>
            </legend>
            {(["servers", "tools"] as const).map((key) => {
              const additions = actions.additions.filter((row) => row.key === key)
              return (
                additions.length > 0 && (
                  <Flex key={key} gap="2" align="baseline" wrap="wrap">
                    <strong>
                      {t(key === "tools" ? "permissions.tools" : "permissions.servers")}
                    </strong>
                    {additions.map(({ name }) => (
                      <Code key={name}>{name}</Code>
                    ))}
                  </Flex>
                )
              )
            })}
            <Flex gap="2" wrap="wrap" mt="3">
              <Button
                type="button"
                onClick={() => {
                  setReviewing(undefined)
                  toggle.current?.focus()
                  onChange(actions.change(true))
                }}
              >
                {t("permissions.stageGroup")}
              </Button>
              <Button
                type="button"
                variant="soft"
                onClick={() => {
                  setReviewing(undefined)
                  allow.current?.focus()
                }}
              >
                {t("settings.cancel")}
              </Button>
            </Flex>
          </fieldset>
        )}
        <ul className="permission-list">{children}</ul>
      </div>
    </section>
  )
}

function PermissionItem({
  row,
  policy,
  saved,
  inventory,
  onChange,
  reviewServer,
}: {
  row: PermissionRow
  policy: Policy
  saved: Policy
  inventory: Inventory
  onChange(policy: Policy): void
  reviewServer(name: string): void
}) {
  const id = useId()
  const { key, name, server } = row
  const availability = key === "tools" ? inventory.toolAvailability?.[name] : undefined
  const help =
    key === "tools" && !server && inventory.builtInTools?.includes(name) && builtInHelp.get(name)
  const { selected, blocked, statusLabel } = permissionResult(row, policy)
  return (
    <li className="permission-row" data-permission-key={key} data-permission-name={name}>
      <div className="permission-name">
        <Code variant="ghost" weight="medium">
          {name}
        </Code>
        {selected !== saved[key].includes(name) && (
          <Badge color="orange">{t("permissions.pendingPolicy")}</Badge>
        )}
      </div>
      <div className="permission-description">
        {key === "servers" && <strong>{t("permissions.serverGate")}</strong>}
        {key === "tools" && !inventory.tools.includes(name) && !server && (
          <Badge color="gray">{t("permissions.notInventory")}</Badge>
        )}
        {availability ? (
          <>
            <Badge color={availability.available ? "gray" : "orange"}>
              {t(
                availability.available
                  ? "permissions.capabilityConfigured"
                  : "permissions.capabilityUnavailable",
              )}
            </Badge>
            <div>{availability.reason}</div>
          </>
        ) : (
          help && t(help)
        )}
      </div>
      <div className="permission-result">
        <div id={id}>
          <StatusLabel tone={blocked ? "warning" : selected ? "success" : "neutral"}>
            {statusLabel}
          </StatusLabel>
          {blocked && server && <div>{t("permissions.serverBlocking", { name: server })}</div>}
        </div>
        {blocked && server && (
          <Button variant="ghost" onClick={() => reviewServer(server)}>
            {t("permissions.reviewServer", { name: server })}
          </Button>
        )}
      </div>
      <Checkbox
        aria-describedby={id}
        aria-label={t(key === "tools" ? "permissions.allowTool" : "permissions.allowServer", {
          name,
        })}
        checked={selected}
        onCheckedChange={(checked) =>
          onChange({
            ...policy,
            [key]:
              checked === true ? [...policy[key], name] : policy[key].filter((v) => v !== name),
          })
        }
      />
    </li>
  )
}

// A control can be inside the viewport but underneath a sticky heading or save bar.
function revealFocusedPermission() {
  const control = document.activeElement
  if (!(control instanceof HTMLElement) || !control.closest(".permission-results")) return
  const { left, top, bottom, width } = control.getBoundingClientRect()
  const visibleAt = (y: number) => control.contains(document.elementFromPoint(left + width / 2, y))
  if (!visibleAt(top + 1) || !visibleAt(bottom - 1)) {
    control.scrollIntoView({ block: "center", behavior: "instant" })
  }
}

export function ToolPermissions({
  actor,
  policy,
  saved,
  inventory,
  onChange,
  dirty,
}: {
  actor: string
  policy: Policy
  saved: Policy
  inventory: Inventory
  onChange(policy: Policy): void
  dirty: boolean
}) {
  const prefix = useId()
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<PermissionFilter>("all")
  const scope = useRef<HTMLDivElement>(null)
  const matrix = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const directory = useRef<HTMLElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const [compact, setCompact] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [picker, setPicker] = useState<{ y: number; sources: Set<string> }>()
  const [selection, setSelection] = useState(new Set<string>())
  const [expansion, setExpansion] = useState(() => readExpansion(actor))
  const [scopedCollapsed, setScopedCollapsed] = useState<string[]>([])
  const filtering = Boolean(query.trim()) || filter !== "all"
  const changes = permissionChangeCount(policy, saved)
  const toolNames = permissionNames("tools", policy, saved, inventory)
  const allGroups = [
    ...toolPermissionGroups(toolNames, inventory),
    ...mcpPermissionGroups(permissionNames("servers", policy, saved, inventory), inventory),
  ]
  const selected = allGroups.filter(({ id }) => selection.has(id))
  const sources = new Set(selected.map(({ id }) => id))
  const visible = visiblePermissionGroups(
    allGroups,
    sources,
    query,
    filter,
    inventory,
    policy,
    saved,
  )
  const matches = visible.flatMap(({ rows }) => rows)
  const total = new Set(matches.filter(({ key }) => key === "tools").map(({ name }) => name)).size
  const expanded = sources.size
    ? [...sources].filter((id) => !scopedCollapsed.includes(id))
    : (expansion ?? allGroups.slice(0, 1).map((group) => group.id))
  const open = compact ? !!picker : !collapsed
  const toggleLabel = t(open ? "permissions.collapseSources" : "permissions.expandSources")
  const sourceSummary = sources.size
    ? t("permissions.selectedSources", { sources: countText(sources.size, "source") })
    : t("permissions.allSources")

  useEffect(() => {
    const element = scope.current
    if (!element) return
    const observer = new ResizeObserver(() => {
      if (!element.offsetWidth) return
      const narrow = element.offsetWidth < 850
      setCompact(narrow)
      if (!narrow) setPicker(undefined)
      matrix.current?.style.setProperty("--permission-scope-height", `${element.offsetHeight}px`)
      revealFocusedPermission()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // The first edit can bring up the fixed changes bar without resizing the toolbar.
  useEffect(() => {
    if (changes > 0) revealFocusedPermission()
  }, [changes])

  function revealResults() {
    requestAnimationFrame(() => {
      const list = results.current
      const bar = scope.current
      if (list && bar && list.getBoundingClientRect().top < bar.getBoundingClientRect().bottom) {
        list.scrollIntoView({ block: "start", behavior: "instant" })
      }
    })
  }

  function toggleDirectory() {
    if (!compact) {
      setCollapsed(!collapsed)
    } else if (!picker) {
      setPicker({ y: window.scrollY, sources })
      requestAnimationFrame(() =>
        directory.current?.scrollIntoView({ block: "nearest", behavior: "instant" }),
      )
    } else {
      setPicker(undefined)
      setScopedCollapsed(scopedCollapsed.filter((id) => sources.has(id)))
      trigger.current?.focus({ preventScroll: true })
      if (
        picker.sources.size === sources.size &&
        [...sources].every((id) => picker.sources.has(id))
      ) {
        requestAnimationFrame(() => window.scrollTo({ top: picker.y, behavior: "instant" }))
      } else {
        revealResults()
      }
    }
  }

  function changeExpansion(next: string[]) {
    if (sources.size) {
      // Keep collapsed groups temporarily deselected in the open picker.
      const hidden = scopedCollapsed.filter((id) => !sources.has(id))
      setScopedCollapsed([...hidden, ...[...sources].filter((id) => !next.includes(id))])
      return
    }
    setExpansion(next)
    try {
      localStorage.setItem(expansionStorageKey(actor), JSON.stringify(next))
    } catch {
      // Expansion still works when local storage is unavailable.
    }
  }

  function reviewServer(name: string) {
    setQuery("")
    setFilter("all")
    changeExpansion([...new Set([...expanded, `mcp:${name}`])])
    requestAnimationFrame(() => {
      const row = [
        ...(matrix.current?.querySelectorAll<HTMLElement>('[data-permission-key="servers"]') ?? []),
      ].find((row) => row.dataset.permissionName === name)
      row?.querySelector<HTMLElement>('[role="checkbox"]')?.focus()
    })
  }

  return (
    <Flex
      direction="column"
      className="tool-permissions"
      data-compact={compact}
      ref={matrix}
      onFocus={revealFocusedPermission}
    >
      <details className="permission-trust" aria-label={t("permissions.credentialAccess")}>
        <summary>{t("permissions.trustSummary")}</summary>
        <Prose>{t("permissions.hostWarning")}</Prose>
      </details>
      <div className="permission-controls" ref={scope}>
        <section className="permission-scope" aria-label={t("permissions.editScope")}>
          <Heading as="h2" tabIndex={-1} id="default-tool-permissions" size="3">
            {t("permissions.shared")}
          </Heading>
          <Text as="p" size="2">
            {t("permissions.sharedHelp")}
          </Text>
          <div role="status">
            {changes > 0 && (
              <Text as="p" size="2">
                {t("permissions.changedCounts", {
                  count: countText(changes, "pending policy change"),
                })}
              </Text>
            )}
          </div>
        </section>

        <div className="tool-search">
          <button
            type="button"
            ref={trigger}
            className="source-toggle"
            data-restricted={!open && sources.size > 0}
            aria-expanded={open}
            title={toggleLabel}
            aria-label={toggleLabel}
            aria-describedby={`${prefix}-selection`}
            aria-controls={`${prefix}-sources`}
            onClick={toggleDirectory}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 20 20"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
              strokeLinecap="round"
            >
              <rect x="2" y="3" width="16" height="14" rx="2.5" />
              <path d="M7 3v14" />
              <path d={open ? "M14 7l-3 3 3 3" : "M11 7l3 3-3 3"} />
            </svg>
          </button>
          <span
            id={`${prefix}-selection`}
            role="status"
            className={compact ? "source-summary" : "visually-hidden"}
          >
            {compact && selected.length === 1 ? selected[0]?.label : sourceSummary}
          </span>
          <span role="status" className="permission-totals">
            {filtering
              ? t("permissions.matchCounts", {
                  tools: countText(total, "matching tool"),
                  servers: countText(
                    matches.filter(({ key }) => key === "servers").length,
                    "matching server",
                  ),
                })
              : t("permissions.groupCounts", {
                  tools: countText(total, "tool name"),
                  groups: countText(visible.length, "source group"),
                })}
          </span>
          <TextField.Root
            aria-label={t("permissions.search")}
            placeholder={t(compact ? "permissions.shortSearch" : "permissions.search")}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              revealResults()
            }}
          >
            <TextField.Slot>
              <MagnifyingGlassIcon aria-hidden="true" />
            </TextField.Slot>
          </TextField.Root>
          <Select.Root
            value={filter}
            onValueChange={(value) => {
              setFilter(value as PermissionFilter)
              revealResults()
            }}
          >
            <Select.Trigger aria-label={t("permissions.toolStatus")}>
              {filter === "all" && !compact ? t("permissions.allStatuses") : undefined}
            </Select.Trigger>
            <Select.Content>
              <Select.Item value="all">{t("permissions.all")}</Select.Item>
              <Select.Item value="selected">{t("permissions.selected")}</Select.Item>
              <Select.Item value="blocked">{t("permissions.blockedPolicy")}</Select.Item>
              <Select.Item value="changed">{t("permissions.pendingChanges")}</Select.Item>
              <Select.Item value="missing">{t("permissions.notInventory")}</Select.Item>
              <Select.Item value="unavailable">
                {t("permissions.capabilityUnavailable")}
              </Select.Item>
            </Select.Content>
          </Select.Root>

          <div className="permission-toolbar">
            {filtering ? (
              <button
                type="button"
                onClick={() => {
                  setQuery("")
                  setFilter("all")
                  revealResults()
                }}
              >
                {t("permissions.clearFilters")}
              </button>
            ) : (
              <>
                <button type="button" onClick={() => changeExpansion(visible.map(({ id }) => id))}>
                  {t("permissions.expandAll")}
                </button>
                <button type="button" onClick={() => changeExpansion([])}>
                  {t("permissions.collapseAll")}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
      <div className="permission-layout">
        <nav
          id={`${prefix}-sources`}
          ref={directory}
          hidden={!open}
          className="source-directory"
          aria-label={t("permissions.sources")}
        >
          <SourceDirectory
            groups={allGroups}
            total={toolNames.length}
            sources={sources}
            onSelect={(next) => {
              setSelection(next)
              if (!compact) {
                setScopedCollapsed(scopedCollapsed.filter((id) => sources.has(id) && next.has(id)))
                revealResults()
              }
            }}
            onClose={compact ? toggleDirectory : undefined}
          />
        </nav>
        <div ref={results} className="permission-results">
          {filtering && !matches.length && (
            <Prose role="status">{t("permissions.noMatches")}</Prose>
          )}
          {(
            [
              { section: "tools", groups: visible.filter((group) => !group.connection) },
              { section: "servers", groups: visible.filter((group) => group.connection) },
            ] as const
          ).map(({ section, groups }) => (
            <section
              key={section}
              className="permission-section"
              hidden={(filtering || sources.size > 0) && !groups.length}
              aria-label={t(
                section === "tools"
                  ? "permissions.individualPermissions"
                  : "permissions.serverPermissions",
              )}
            >
              <Heading as="h3" size="3" className="visually-hidden">
                {t(section === "tools" ? "permissions.tools" : "permissions.servers")}
              </Heading>
              {!groups.length && (
                <Text as="p" size="2" className="empty-state">
                  {t(
                    section === "tools" ? "permissions.noKnownTools" : "permissions.noKnownServers",
                  )}
                </Text>
              )}
              {groups.map((group) => (
                <PermissionGroup
                  key={group.id}
                  group={group}
                  expanded={filtering || expanded.includes(group.id)}
                  policy={policy}
                  onChange={onChange}
                  onToggle={
                    filtering
                      ? undefined
                      : () =>
                          changeExpansion(
                            expanded.includes(group.id)
                              ? expanded.filter((id) => id !== group.id)
                              : [...expanded, group.id],
                          )
                  }
                >
                  {group.rows.map((row) => (
                    <PermissionItem
                      key={`${row.key}:${row.name}`}
                      row={row}
                      policy={policy}
                      saved={saved}
                      inventory={inventory}
                      onChange={onChange}
                      reviewServer={reviewServer}
                    />
                  ))}
                </PermissionGroup>
              ))}
            </section>
          ))}
        </div>
      </div>
      <details className="permission-rules">
        <summary>{t("permissions.rules")}</summary>
        <Text as="p" size="2">
          {t("permissions.gateHelp")}
        </Text>
        <Text as="p" size="2" color="gray">
          {t("permissions.rulesHelp")}
        </Text>
        <Text as="p" size="2">
          {t("permissions.registrationHelp")}
        </Text>
        <Text as="p" size="2">
          {t("permissions.groupActionsHelp")}
        </Text>
        <Panel className="permission-summary">
          <DataList.Root size="2" className="data-list">
            <DataList.Item className="data-row">
              <DataList.Label>{t("permissions.saved")}</DataList.Label>
              <DataList.Value>{permissionSummary(saved)}</DataList.Value>
            </DataList.Item>
            {dirty && (
              <DataList.Item className="data-row">
                <DataList.Label>{t("permissions.draft")}</DataList.Label>
                <DataList.Value>{permissionSummary(policy)}</DataList.Value>
              </DataList.Item>
            )}
          </DataList.Root>
          <Prose size="2" color="gray" className="section-copy">
            {t("permissions.countsHelp")}
          </Prose>
        </Panel>
      </details>
    </Flex>
  )
}
