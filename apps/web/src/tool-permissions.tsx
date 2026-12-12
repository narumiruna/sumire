import { ChevronDownIcon, ChevronRightIcon } from "@radix-ui/react-icons"
import {
  Badge,
  Button,
  Callout,
  Checkbox,
  Code,
  DataList,
  Flex,
  Heading,
  Text,
  TextField,
} from "@radix-ui/themes"
import { type ReactNode, useEffect, useId, useRef, useState } from "react"
import type { Inventory, Policy } from "./api.js"
import { t } from "./i18n.js"
import { SectionSelect as Select } from "./sections.js"
import { countText } from "./status-text.js"
import { Panel, Prose, StatusLabel, TableToolbar } from "./surfaces.js"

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
  | "all"
  | "missing"
  | "unavailable"
  | "selected"
  | "blocked"
  | "changed"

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
  return {
    canSelect: rows.some(({ key, name }) => !policy[key].includes(name)),
    canClear: rows.some(({ key, name }) => policy[key].includes(name)),
    change(checked: boolean): Policy {
      const tools = new Set(policy.tools)
      const servers = new Set(policy.servers)
      for (const { key, name } of rows) {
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
  const count = countText(group.rows.filter(({ key }) => key === "tools").length, "tool")
  return (
    <section className="permission-group" aria-label={group.label}>
      <div className="permission-group-heading">
        <Flex align="center" gap="2" wrap="wrap">
          <Heading as="h4" size="2">
            {onToggle ? (
              <Button
                variant="ghost"
                className="permission-group-toggle"
                aria-expanded={expanded}
                aria-controls={id}
                onClick={onToggle}
              >
                {expanded ? (
                  <ChevronDownIcon aria-hidden="true" />
                ) : (
                  <ChevronRightIcon aria-hidden="true" />
                )}
                <Text>{group.label} ·</Text>
                <Badge color="gray" variant="soft">
                  {count}
                </Badge>
              </Button>
            ) : (
              <>
                {group.label} · {count}
              </>
            )}
          </Heading>
          {group.connection && (
            <Badge color="gray" variant="soft">
              {t(
                group.connection === "missing"
                  ? "permissions.notInventory"
                  : group.connection === "disabled"
                    ? "permissions.connectionDisabled"
                    : "permissions.connectionEnabled",
              )}
            </Badge>
          )}
        </Flex>
        {expanded && (
          <div className="permission-matrix-heading" aria-hidden="true">
            <strong>
              {t(group.connection ? "permissions.toolOrServerName" : "permissions.toolName")}
            </strong>
            <strong>{t("permissions.allow")}</strong>
            <strong>{t("permissions.effective")}</strong>
          </div>
        )}
      </div>
      <div id={id} hidden={!expanded}>
        {expanded && onToggle && (
          <Flex
            gap="2"
            wrap="wrap"
            py="2"
            role="group"
            aria-label={t("permissions.groupActions", { name: group.label })}
          >
            <Button
              size="1"
              variant="soft"
              disabled={!actions.canSelect}
              onClick={() => onChange(actions.change(true))}
            >
              {t("permissions.groupAllow")}
            </Button>
            <Button
              size="1"
              variant="outline"
              disabled={!actions.canClear}
              onClick={() => onChange(actions.change(false))}
            >
              {t("permissions.groupClear")}
            </Button>
          </Flex>
        )}
        <ul className="permission-list">{children}</ul>
      </div>
    </section>
  )
}

// A control can be inside the viewport but underneath a sticky heading or save bar.
function revealFocusedPermission() {
  const control = document.activeElement
  if (!(control instanceof HTMLElement) || !control.closest(".permission-row")) return
  const { left, top, width, height } = control.getBoundingClientRect()
  if (!control.contains(document.elementFromPoint(left + width / 2, top + height / 2))) {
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
  const scope = useRef<HTMLElement>(null)
  const filtering = Boolean(query.trim()) || filter !== "all"
  const changes = permissionChangeCount(policy, saved)
  const matrix = useRef<HTMLDivElement>(null)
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
  useEffect(() => {
    const element = scope.current
    if (!element) return
    const measure = () => {
      element.parentElement?.style.setProperty(
        "--permission-scope-height",
        `${element.offsetHeight}px`,
      )
      revealFocusedPermission()
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [])
  const term = query.trim().toLowerCase()
  const toolNames = permissionNames("tools", policy, saved, inventory)
  const serverNames = permissionNames("servers", policy, saved, inventory)
  const toolGroups = toolPermissionGroups(toolNames, inventory)
  const serverGroups = mcpPermissionGroups(serverNames, inventory)
  const allGroups = [...toolGroups, ...serverGroups]
  const matchingGroups = (groups: PermissionGroupData[]) =>
    filtering
      ? groups
          .map((group) => ({
            ...group,
            rows: group.rows.filter(
              (row) =>
                `${row.name} ${group.label}`.toLowerCase().includes(term) &&
                permissionMatches(row, inventory, filter, policy, saved),
            ),
          }))
          .filter((group) => group.rows.length > 0)
      : groups
  const tools = matchingGroups(toolGroups)
  const mcp = matchingGroups(serverGroups)
  const matches = [...tools, ...mcp].flatMap((group) => group.rows)
  const [expansion, setExpansion] = useState(() => readExpansion(actor))
  const expanded = expansion ?? allGroups.slice(0, 1).map((group) => group.id)
  function changeExpansion(next: string[]) {
    setExpansion(next)
    try {
      localStorage.setItem(expansionStorageKey(actor), JSON.stringify(next))
    } catch {
      // Expansion still works when local storage is unavailable.
    }
  }
  return (
    <Flex
      direction="column"
      gap="4"
      className="settings-stack tool-permissions"
      ref={matrix}
      onFocus={revealFocusedPermission}
    >
      <section ref={scope} className="permission-scope" aria-label={t("permissions.editScope")}>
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
      <Callout.Root color="amber" aria-label={t("permissions.credentialAccess")}>
        <Callout.Text>{t("permissions.hostWarning")}</Callout.Text>
      </Callout.Root>
      <TableToolbar className="tool-search">
        <label className="form-field" htmlFor={`${prefix}-search`}>
          {t("permissions.search")}
          <TextField.Root
            id={`${prefix}-search`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <label className="form-field" htmlFor={`${prefix}-filter`}>
          {t("permissions.toolStatus")}
          <Select.Root
            value={filter}
            onValueChange={(value) => setFilter(value as PermissionFilter)}
          >
            <Select.Trigger id={`${prefix}-filter`} aria-label={t("permissions.toolStatus")} />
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
        </label>
      </TableToolbar>
      {filtering && (
        <Flex gap="2" wrap="wrap" align="center">
          <Text role="status" size="2">
            {t("permissions.matchCounts", {
              tools: countText(
                new Set(matches.filter(({ key }) => key === "tools").map(({ name }) => name)).size,
                "matching tool",
              ),
              servers: countText(
                matches.filter(({ key }) => key === "servers").length,
                "matching server",
              ),
            })}
          </Text>
          <Button
            variant="ghost"
            onClick={() => {
              setQuery("")
              setFilter("all")
            }}
          >
            {t("permissions.clearFilters")}
          </Button>
        </Flex>
      )}
      {filtering && !matches.length && <Prose role="status">{t("permissions.noMatches")}</Prose>}
      {!filtering && (
        <Flex gap="3" wrap="wrap" align="center" justify="between" className="permission-toolbar">
          <Text size="2" color="gray">
            {t("permissions.groupCounts", {
              tools: countText(toolNames.length, "tool name"),
              groups: countText(allGroups.length, "source group"),
            })}
          </Text>
          <Flex gap="2" wrap="wrap">
            <Button
              variant="soft"
              onClick={() => changeExpansion(allGroups.map((group) => group.id))}
            >
              {t("permissions.expandAll")}
            </Button>
            <Button variant="soft" onClick={() => changeExpansion([])}>
              {t("permissions.collapseAll")}
            </Button>
          </Flex>
        </Flex>
      )}
      {(
        [
          { section: "tools", groups: tools },
          { section: "servers", groups: mcp },
        ] as const
      ).map(({ section, groups }) => (
        <Panel
          key={section}
          className="permission-section"
          hidden={filtering && !groups.length}
          aria-label={t(
            section === "tools"
              ? "permissions.individualPermissions"
              : "permissions.serverPermissions",
          )}
        >
          <Heading as="h3" size="3" className="section-heading">
            {t(section === "tools" ? "permissions.tools" : "permissions.servers")}
          </Heading>
          {section === "servers" && (
            <Text as="p" size="2" color="gray">
              {t("permissions.gateHelp")}
            </Text>
          )}
          {!groups.length && (
            <Text as="p" size="2" className="empty-state">
              {t(section === "tools" ? "permissions.noKnownTools" : "permissions.noKnownServers")}
            </Text>
          )}
          {groups.map((group, groupIndex) => (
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
              {group.rows.map((row, index) => {
                const { key, name, server } = row
                const id = `${prefix}-${section}-${groupIndex}-${index}`
                const availability =
                  key === "tools" ? inventory.toolAvailability?.[name] : undefined
                const { selected, blocked, statusLabel } = permissionResult(row, policy)
                return (
                  <li
                    key={`${key}:${name}`}
                    className="permission-row"
                    data-permission-key={key}
                    data-permission-name={name}
                  >
                    <div className="permission-name">
                      <Code variant="ghost" weight="medium">
                        {name}
                      </Code>
                      {availability && (
                        <Flex direction="column" gap="1" mt="1">
                          <Badge color={availability.available ? "gray" : "orange"}>
                            {availability.available
                              ? t("permissions.capabilityConfigured")
                              : t("permissions.capabilityUnavailable")}
                          </Badge>
                          <Text as="p" size="2">
                            {availability.reason}
                          </Text>
                        </Flex>
                      )}
                      {key === "tools" && !inventory.tools.includes(name) && !server && (
                        <Text as="p" size="2">
                          <Badge color="gray">{t("permissions.notInventory")}</Badge>
                        </Text>
                      )}
                      {key === "servers" && (
                        <Text as="p" size="2">
                          <Badge color="gray">{t("permissions.serverGate")}</Badge>
                        </Text>
                      )}
                    </div>
                    <label className="check" htmlFor={id}>
                      <Checkbox
                        id={id}
                        aria-describedby={`${id}-status`}
                        aria-label={t(
                          key === "tools" ? "permissions.allowTool" : "permissions.allowServer",
                          { name },
                        )}
                        checked={selected}
                        onCheckedChange={(checked) =>
                          onChange({
                            ...policy,
                            [key]:
                              checked === true
                                ? [...policy[key], name]
                                : policy[key].filter((v) => v !== name),
                          })
                        }
                      />
                      <span className="permission-mobile-label">{t("permissions.allow")}</span>
                    </label>
                    <div>
                      <div id={`${id}-status`}>
                        <StatusLabel tone={blocked ? "warning" : "neutral"}>
                          {statusLabel}
                        </StatusLabel>
                        {blocked && server && (
                          <Text as="p" size="2">
                            {t("permissions.serverBlocking", { name: server })}
                          </Text>
                        )}
                      </div>
                      {blocked && server && (
                        <Button variant="ghost" onClick={() => reviewServer(server)}>
                          {t("permissions.reviewServer", { name: server })}
                        </Button>
                      )}
                    </div>
                    {selected !== saved[key].includes(name) && (
                      <Badge color="orange" className="permission-pending">
                        {t("permissions.pendingPolicy")}
                      </Badge>
                    )}
                  </li>
                )
              })}
            </PermissionGroup>
          ))}
        </Panel>
      ))}
      <details className="permission-rules">
        <summary>{t("permissions.rules")}</summary>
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
