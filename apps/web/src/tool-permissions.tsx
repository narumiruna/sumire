import { effectivePolicy } from "@narumitw/sumire-policy"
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
import type { Inventory, Policy, Selection } from "./api.js"
import { t } from "./i18n.js"
import { SectionSelect as Select } from "./sections.js"
import { countText } from "./status-text.js"
import { Panel, Prose, StatusLabel, TableToolbar } from "./surfaces.js"

export function defaultPermissionSummary(policy: Policy) {
  const effective = effectivePolicy(policy, 0)
  return t("permissions.defaultSummary", {
    tools: countText(effective.tools.length, "default tool name"),
    servers: countText(effective.servers.length, "default MCP server gate"),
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
      ...(policy.defaults[key] ?? []),
      ...(saved.defaults[key] ?? []),
      ...Object.values(policy.chats).flatMap((chat) => chat[key] ?? []),
    ]),
  ]
}

export function permissionConflicts(policy: Policy) {
  return (["tools", "servers"] as const).flatMap((key) => {
    const names = new Set([
      ...(policy.defaults[key] ?? []),
      ...Object.values(policy.chats).flatMap((chat) => chat[key] ?? []),
    ])
    return [...names]
      .filter((name) => !policy[key].includes(name))
      .map((name) => ({
        key,
        name,
        defaults: policy.defaults[key]?.includes(name) ?? false,
        chats: Object.entries(policy.chats)
          .filter(([, chat]) => chat[key]?.includes(name))
          .map(([id]) => id),
      }))
  })
}

export function permissionResult(
  key: "tools" | "servers",
  name: string,
  policy: Policy,
  inventory: Inventory,
  chat?: { selection: Selection; effective: ReturnType<typeof effectivePolicy> },
) {
  const effective = chat?.effective ?? effectivePolicy(policy, 0)
  const selection = chat?.selection[key] ?? policy.defaults[key] ?? []
  const source = effective.sources[key] === "chat" ? "Chat override" : "Shared defaults"
  const sourceLabel = t(
    effective.sources[key] === "chat" ? "permissions.sourceChat" : "permissions.sourceDefaults",
  )
  const gates = key === "tools" ? inventory.mcp.filter((server) => server.tools.includes(name)) : []
  const blockedServers = gates.filter((server) => !effective.servers.includes(server.name))
  return {
    selected: selection.includes(name),
    source,
    sourceLabel,
    statusLabel: !policy[key].includes(name)
      ? t("permissions.unavailableGlobally")
      : !effective[key].includes(name)
        ? t("permissions.notSelected")
        : blockedServers.length
          ? t("permissions.serverBlocked")
          : t("permissions.allowed"),
    blockingLabel: !policy[key].includes(name)
      ? t("permissions.globalPolicy")
      : !selection.includes(name)
        ? sourceLabel
        : blockedServers.length
          ? t("permissions.serverBlocking", {
              servers: blockedServers.map((server) => server.name).join(", "),
            })
          : null,
    status: !policy[key].includes(name)
      ? "Unavailable globally"
      : !effective[key].includes(name)
        ? "Not selected"
        : blockedServers.length
          ? "Server gate blocked"
          : "Allowed",
    blocking: !policy[key].includes(name)
      ? "Global policy"
      : !selection.includes(name)
        ? source
        : blockedServers.length
          ? `MCP server permission: ${blockedServers.map((server) => server.name).join(", ")}`
          : null,
    blockedServers,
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
  key: "tools" | "servers",
  name: string,
  inventory: Inventory,
  filter: PermissionFilter,
  policy?: Policy,
  saved?: Policy,
) {
  if (filter === "all") return true
  if (filter === "selected") return Boolean(policy?.defaults[key]?.includes(name))
  if (filter === "changed")
    return Boolean(
      policy &&
        saved &&
        (policy[key].includes(name) !== saved[key].includes(name) ||
          Boolean(policy.defaults[key]?.includes(name)) !==
            Boolean(saved.defaults[key]?.includes(name))),
    )
  if (filter === "blocked") {
    if (!policy?.defaults[key]?.includes(name)) return false
    if (!policy[key].includes(name)) return true
    const sources =
      key === "tools" ? inventory.mcp.filter((server) => server.tools.includes(name)) : []
    return sources.some(
      (server) =>
        !policy.servers.includes(server.name) || !policy.defaults.servers?.includes(server.name),
    )
  }
  if (filter === "unavailable")
    return key === "tools" && inventory.toolAvailability?.[name]?.available === false
  return key === "tools"
    ? !inventory.tools.includes(name) &&
        !inventory.mcp.some((server) => server.tools.includes(name))
    : !inventory.mcp.some((server) => server.name === name)
}

export function permissionChangeCounts(policy: Policy, saved: Policy, inventory: Inventory) {
  let global = 0
  let defaults = 0
  for (const key of ["tools", "servers"] as const) {
    for (const name of permissionNames(key, policy, saved, inventory)) {
      if (policy[key].includes(name) !== saved[key].includes(name)) global++
      if (
        Boolean(policy.defaults[key]?.includes(name)) !==
        Boolean(saved.defaults[key]?.includes(name))
      )
        defaults++
    }
  }
  return { global, defaults }
}

type PermissionKind = "tools" | "servers"
type PermissionRow = { key: PermissionKind; name: string }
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
      rows: [{ key: "servers", name }, ...[...new Set(server?.tools)].map(toolRow)],
      connection: !server ? "missing" : server.enabled === false ? "disabled" : "enabled",
    }
  })
}

type GroupScope = "global" | "defaults"

export function groupPermissionActions(policy: Policy, rows: PermissionRow[], scope: GroupScope) {
  const current = scope === "global" ? policy : policy.defaults
  const additions = rows.filter(
    ({ key, name }) =>
      !current[key]?.includes(name) && (scope === "global" || policy[key].includes(name)),
  )
  const removals = rows.filter(({ key, name }) => current[key]?.includes(name))

  return {
    canSelect: additions.length > 0,
    canClear: removals.length > 0,
    change(checked: boolean): Policy {
      function update(key: PermissionKind) {
        const names = new Set(
          (checked ? additions : removals).filter((row) => row.key === key).map((row) => row.name),
        )
        const before = current[key]
        if (names.size === 0) return before
        return checked ? [...(before ?? []), ...names] : before?.filter((name) => !names.has(name))
      }
      const tools = update("tools")
      const servers = update("servers")
      return scope === "global"
        ? { ...policy, tools: tools ?? [], servers: servers ?? [] }
        : {
            ...policy,
            defaults: { ...policy.defaults, tools: tools ?? null, servers: servers ?? null },
          }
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

function GroupActions({
  group,
  globalEditing,
  policy,
  onChange,
}: {
  group: PermissionGroupData
  globalEditing: boolean
  policy: Policy
  onChange(policy: Policy): void
}) {
  const scopes: GroupScope[] = globalEditing ? ["global", "defaults"] : ["defaults"]
  return (
    <Flex
      gap="2"
      wrap="wrap"
      py="2"
      role="group"
      aria-label={t("permissions.groupActions", { name: group.label })}
    >
      {scopes.map((scope) => {
        const actions = groupPermissionActions(policy, group.rows, scope)
        return (
          <Flex key={scope} gap="2" wrap="wrap">
            <Button
              size="1"
              variant="soft"
              disabled={!actions.canSelect}
              onClick={() => onChange(actions.change(true))}
            >
              {t(
                scope === "global"
                  ? "permissions.groupAllowGlobal"
                  : "permissions.groupSelectDefaults",
              )}
            </Button>
            <Button
              size="1"
              variant="outline"
              disabled={!actions.canClear}
              onClick={() => onChange(actions.change(false))}
            >
              {t(
                scope === "global"
                  ? "permissions.groupClearGlobal"
                  : "permissions.groupClearDefaults",
              )}
            </Button>
          </Flex>
        )
      })}
    </Flex>
  )
}

function PermissionGroup({
  group,
  expanded,
  globalEditing,
  policy,
  onChange,
  onToggle,
  children,
}: {
  group: PermissionGroupData
  expanded: boolean
  globalEditing: boolean
  policy: Policy
  onChange(policy: Policy): void
  onToggle?(): void
  children: ReactNode
}) {
  const id = useId()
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
            <strong hidden={!globalEditing}>{t("permissions.globalAllowed")}</strong>
            <strong>{t("permissions.defaultChat")}</strong>
            <strong>{t("permissions.effective")}</strong>
          </div>
        )}
      </div>
      <div id={id} hidden={!expanded}>
        {expanded && onToggle && (
          <GroupActions
            group={group}
            globalEditing={globalEditing}
            policy={policy}
            onChange={onChange}
          />
        )}
        <ul className="permission-list">{children}</ul>
      </div>
    </section>
  )
}

export function ToolPermissions({
  actor,
  policy,
  saved,
  inventory,
  onChange,
  onChat,
  defaultContext,
  dirty,
  selectedChat = "",
}: {
  actor: string
  policy: Policy
  saved: Policy
  inventory: Inventory
  onChange(policy: Policy): void
  onChat(id: string): void
  defaultContext: boolean
  dirty: boolean
  selectedChat?: string
}) {
  const prefix = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const [query, setQuery] = useState("")
  const [globalEditing, setGlobalEditing] = useState(false)
  const [filter, setFilter] = useState<PermissionFilter>("all")
  const scope = useRef<HTMLElement>(null)
  const filtering = Boolean(query.trim()) || filter !== "all"
  const changes = permissionChangeCounts(policy, saved, inventory)
  const conflicts = permissionConflicts(policy)
  const matrix = useRef<HTMLDivElement>(null)
  function repairPermission(key: "tools" | "servers", name: string, global = true) {
    setGlobalEditing(global)
    setQuery("")
    setFilter("all")
    changeExpansion(allGroups.map((group) => group.id))
    requestAnimationFrame(() => {
      const row = [
        ...(matrix.current?.querySelectorAll<HTMLElement>("[data-permission-name]") ?? []),
      ].find((row) => row.dataset.permissionName === name && row.dataset.permissionKey === key)
      row
        ?.querySelector<HTMLElement>(
          `[data-permission-control="${global ? "global" : "default"}"] [role="checkbox"]`,
        )
        ?.focus()
    })
  }
  useEffect(() => {
    const element = scope.current
    if (!element) return
    const measure = () =>
      element.parentElement?.style.setProperty(
        "--permission-scope-height",
        `${element.offsetHeight}px`,
      )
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
              ({ key, name }) =>
                `${name} ${group.label}`.toLowerCase().includes(term) &&
                permissionMatches(key, name, inventory, filter, policy, saved),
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
  useEffect(() => {
    if (defaultContext) {
      setGlobalEditing(false)
      heading.current?.focus()
    }
  }, [defaultContext])
  return (
    <Flex
      direction="column"
      gap="4"
      className="settings-stack tool-permissions"
      ref={matrix}
      data-global-editing={globalEditing}
    >
      <section ref={scope} className="permission-scope" aria-label={t("permissions.editScope")}>
        <Heading as="h2" ref={heading} tabIndex={-1} id="default-tool-permissions" size="3">
          {globalEditing ? t("permissions.editGlobalDefaults") : t("permissions.editDefaults")}
        </Heading>
        <Flex gap="2" wrap="wrap" aria-label={t("permissions.scope")}>
          <Button
            variant="soft"
            aria-pressed={globalEditing}
            onClick={() => setGlobalEditing(true)}
          >
            {t("permissions.globalPolicy")}
          </Button>
          <Button
            variant="soft"
            aria-pressed={!globalEditing}
            onClick={() => setGlobalEditing(false)}
          >
            {t("permissions.sourceDefaults")}
          </Button>
          <Button
            variant="soft"
            aria-label={
              selectedChat
                ? t("permissions.selectedChat", { id: selectedChat })
                : t("permissions.noSelectedChat")
            }
            disabled={!selectedChat}
            onClick={() => onChat(selectedChat)}
          >
            {selectedChat ? t("permissions.chatName", { id: selectedChat }) : t("permissions.chat")}
          </Button>
        </Flex>
        <Text as="p" size="1">
          {globalEditing ? t("permissions.globalHelp") : t("permissions.defaultsHelp")}
        </Text>
        {(changes.global > 0 || changes.defaults > 0) && (
          <Text as="p" size="2">
            {t("permissions.changedCounts", {
              global: countText(changes.global, "changed global tool/server name"),
              defaults: countText(changes.defaults, "changed shared-default tool/server name"),
            })}
          </Text>
        )}
      </section>
      <Callout.Root color="amber" aria-label={t("permissions.credentialAccess")}>
        <Callout.Text>{t("permissions.hostWarning")}</Callout.Text>
      </Callout.Root>
      {conflicts.length > 0 && (
        <section className="permission-conflicts" aria-label={t("permissions.retainedConflicts")}>
          <Heading as="h3" size="3">
            {t("permissions.cannotSaveCount", {
              count: countText(conflicts.length, "tool/server name"),
            })}
          </Heading>
          <Text as="p" size="2">
            {t("permissions.conflictsHelp")}
          </Text>
          <ul>
            {conflicts.map((conflict) => (
              <li key={`${conflict.key}:${conflict.name}`}>
                <Code>{conflict.name}</Code> ·{" "}
                {conflict.defaults ? t("permissions.conflictDefaults") : ""}
                {conflict.chats.length > 0
                  ? t("permissions.chatOverrides", {
                      count: countText(conflict.chats.length, "explicit chat override"),
                      chats: conflict.chats.join(", "),
                    })
                  : ""}
                <Button
                  variant="ghost"
                  onClick={() => repairPermission(conflict.key, conflict.name)}
                >
                  {t("permissions.reviewGlobalName", { name: conflict.name })}
                </Button>
                {conflict.defaults && (
                  <Button
                    variant="ghost"
                    onClick={() => repairPermission(conflict.key, conflict.name, false)}
                  >
                    {t("permissions.reviewSharedName", { name: conflict.name })}
                  </Button>
                )}
                {conflict.chats.map((id) => (
                  <Button key={id} variant="ghost" onClick={() => onChat(id)}>
                    {t("permissions.reviewChat", { id })}
                  </Button>
                ))}
              </li>
            ))}
          </ul>
        </section>
      )}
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
              <Select.Item value="selected">{t("permissions.selectedDefault")}</Select.Item>
              <Select.Item value="blocked">{t("permissions.blockedPolicy")}</Select.Item>
              <Select.Item value="changed">{t("permissions.pendingChanges")}</Select.Item>
              <Select.Item value="missing">{t("permissions.notInventory")}</Select.Item>
              <Select.Item value="unavailable">
                {t("permissions.capabilityUnavailable")}
              </Select.Item>
            </Select.Content>
          </Select.Root>
        </label>
        <Button
          variant="soft"
          aria-pressed={globalEditing}
          onClick={() => setGlobalEditing(!globalEditing)}
        >
          {t("permissions.editGlobal")}
        </Button>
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
              globalEditing={globalEditing}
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
              {group.rows.map(({ key, name }, index) => {
                const id = `${prefix}-${section}-${groupIndex}-${index}`
                const availability =
                  key === "tools" ? inventory.toolAvailability?.[name] : undefined
                const result = permissionResult(key, name, policy, inventory)
                const global = policy[key].includes(name)
                const selected = policy.defaults[key]?.includes(name) ?? false
                const refs = Object.entries(policy.chats).filter(([, chat]) =>
                  chat[key]?.includes(name),
                )
                const removed = saved[key].includes(name) && !global
                const restored =
                  !saved[key].includes(name) && global && (selected || refs.length > 0)
                const servers =
                  key === "tools" ? inventory.mcp.filter((m) => m.tools.includes(name)) : []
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
                      {servers.length > 1 && (
                        <Text as="p" size="2">
                          {t("permissions.serverRequirement", {
                            servers: servers.map((m) => m.name).join(", "),
                          })}
                        </Text>
                      )}
                      {key === "tools" && !inventory.tools.includes(name) && !servers.length && (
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
                    <label
                      className="check"
                      htmlFor={`${id}-global`}
                      hidden={!globalEditing}
                      data-permission-control="global"
                    >
                      <Checkbox
                        id={`${id}-global`}
                        aria-label={t(
                          key === "tools" ? "permissions.globalTool" : "permissions.globalServer",
                          { name },
                        )}
                        checked={global}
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
                      <span className="permission-mobile-label">
                        {t("permissions.globalAllowed")}
                      </span>
                    </label>
                    <div>
                      <label
                        className="check"
                        htmlFor={`${id}-default`}
                        data-permission-control="default"
                      >
                        <Checkbox
                          id={`${id}-default`}
                          aria-describedby={`${id}-status`}
                          aria-label={t(
                            key === "tools"
                              ? "permissions.defaultTool"
                              : "permissions.defaultServer",
                            { name },
                          )}
                          checked={selected}
                          disabled={!global && !selected}
                          onCheckedChange={(checked) =>
                            onChange({
                              ...policy,
                              defaults: {
                                ...policy.defaults,
                                [key]:
                                  checked === true
                                    ? [...(policy.defaults[key] ?? []), name]
                                    : (policy.defaults[key] ?? []).filter((v) => v !== name),
                              },
                            })
                          }
                        />
                        <span className="permission-mobile-label">
                          {t("permissions.useDefault")}
                        </span>
                      </label>
                    </div>
                    <div>
                      <div id={`${id}-status`}>
                        <StatusLabel tone={!global && selected ? "warning" : "neutral"}>
                          {result.statusLabel}
                        </StatusLabel>
                        {!global && selected && (
                          <Text as="p" size="2">
                            {t("permissions.selectionRetained")}
                          </Text>
                        )}
                      </div>
                      <Text as="p" size="2">
                        {t("permissions.configuredSummary", {
                          selection: t(selected ? "permissions.allow" : "permissions.deny"),
                          source: result.sourceLabel,
                        })}
                      </Text>
                      {result.blocking && (
                        <div>
                          <Text as="p" size="2">
                            {t("permissions.blockingSource", {
                              source: result.blockingLabel ?? "",
                            })}
                          </Text>
                          {!global ? (
                            <Button variant="ghost" onClick={() => repairPermission(key, name)}>
                              {t("permissions.reviewGlobal")}
                            </Button>
                          ) : !selected ? (
                            <Button
                              variant="ghost"
                              onClick={() => repairPermission(key, name, false)}
                            >
                              {t("permissions.reviewShared")}
                            </Button>
                          ) : (
                            result.blockedServers.map((server) => (
                              <Button
                                key={server.name}
                                variant="ghost"
                                onClick={() =>
                                  repairPermission(
                                    "servers",
                                    server.name,
                                    !policy.servers.includes(server.name),
                                  )
                                }
                              >
                                {t("permissions.reviewServer", { name: server.name })}
                              </Button>
                            ))
                          )}
                        </div>
                      )}
                      {servers.map((server) => (
                        <Text key={server.name} as="p" size="2">
                          {t("permissions.serverGateState", {
                            name: server.name,
                            state: t(
                              policy.servers.includes(server.name) &&
                                policy.defaults.servers?.includes(server.name)
                                ? "permissions.gateAllowed"
                                : "permissions.serverPermissionBlocked",
                            ),
                          })}
                        </Text>
                      ))}
                    </div>
                    {removed && (
                      <Text as="p" size="2" color="orange" className="permission-impact">
                        {t("permissions.removalImpact")}
                      </Text>
                    )}
                    {restored && (
                      <Text as="p" size="2" color="orange" className="permission-impact">
                        {t("permissions.restoreImpact")}
                      </Text>
                    )}
                    {!global && (selected || refs.length > 0) && (
                      <Callout.Root color="orange" className="permission-impact">
                        <Callout.Text>
                          {t("permissions.cannotSaveRetained", {
                            defaults: selected ? t("permissions.retainedDefaults") : "",
                            chats: refs.length > 0 ? t("permissions.retainedChats") : "",
                          })}
                        </Callout.Text>
                      </Callout.Root>
                    )}
                    {(global !== saved[key].includes(name) ||
                      selected !== (saved.defaults[key]?.includes(name) ?? false)) && (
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
              <DataList.Label>{t("permissions.savedDefaults")}</DataList.Label>
              <DataList.Value>{defaultPermissionSummary(saved)}.</DataList.Value>
            </DataList.Item>
            {dirty && (
              <DataList.Item className="data-row">
                <DataList.Label>{t("permissions.draftDefaults")}</DataList.Label>
                <DataList.Value>{defaultPermissionSummary(policy)}.</DataList.Value>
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
