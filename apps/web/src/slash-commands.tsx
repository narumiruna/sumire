import { type CommandId, commandIds } from "@narumitw/sumire-policy"
import { Code, Flex, Heading, Switch, Text } from "@radix-ui/themes"
import type { Inventory, Policy } from "./api.js"
import { t } from "./i18n.js"
import { Panel, Prose, StatusLabel } from "./surfaces.js"
import "./slash-commands.css"

const groups = [
  ["common", ["bash", "f", "t"]],
  ["info", ["start", "help", "id"]],
  ["conversation", ["cancel", "reset"]],
  ["access", ["allow", "admin"]],
] as const satisfies readonly [string, readonly CommandId[]][]

const statusTones = {
  "commands.available": "success",
  "commands.adminOnly": "neutral",
  "commands.needsNative": "warning",
  "commands.needsPermission": "warning",
  "settings.disabled": "neutral",
  "commands.paused": "warning",
} as const
type CommandStatus = keyof typeof statusTones

function commandStatus(id: CommandId, policy: Policy, inventory: Inventory): CommandStatus {
  const { paused, enabled } = policy.slashCommands
  if (paused) return "commands.paused"
  if (!enabled.includes(id)) return "settings.disabled"
  if (id === "bash") {
    if (inventory.vmBackend !== "native" || !inventory.builtInTools?.includes("bash"))
      return "commands.needsNative"
    if (!policy.tools.includes("bash")) return "commands.needsPermission"
  }
  return id === "admin" ? "commands.adminOnly" : "commands.available"
}

function statusBadge(status: CommandStatus, count?: number) {
  return (
    <StatusLabel key={status} tone={statusTones[status]}>
      {count === undefined ? t(status) : t("commands.statusCount", { status: t(status), count })}
    </StatusLabel>
  )
}

export function SlashCommands({
  policy,
  inventory,
  onChange,
}: {
  policy: Policy
  inventory: Inventory
  onChange(value: Policy["slashCommands"]): void
}) {
  const { paused, enabled } = policy.slashCommands
  const totals = new Map<CommandStatus, number>([["commands.available", 0]])
  for (const id of commandIds) {
    const status = commandStatus(id, policy, inventory)
    totals.set(status, (totals.get(status) ?? 0) + 1)
  }
  const count = (ids: readonly CommandId[]) =>
    t("commands.selected", {
      selected: ids.filter((id) => enabled.includes(id)).length,
      total: ids.length,
    })

  return (
    <Flex direction="column" gap="4" className="slash-commands">
      <Prose>{t("commands.scope")}</Prose>
      <Flex align="center" gap="2" wrap="wrap" role="status">
        <Text weight="medium">{count(commandIds)}</Text>
        {Array.from(totals, ([status, total]) => statusBadge(status, total))}
      </Flex>
      <Panel className="command-pause" data-paused={paused}>
        <div>
          <Heading as="h2" size="4" id="command-pause-label">
            {t("commands.pause")}
          </Heading>
          <Prose id="command-pause-help">
            {t(paused ? "commands.resumeHelp" : "commands.pauseHelp")}
          </Prose>
        </div>
        <Switch
          id="command-pause"
          size="3"
          radius="full"
          aria-labelledby="command-pause-label"
          aria-describedby="command-pause-help"
          checked={paused}
          onCheckedChange={(paused) => onChange({ paused, enabled })}
        />
      </Panel>
      {groups.map(([group, ids]) => (
        <Panel key={group} aria-labelledby={`command-group-${group}`}>
          <Flex justify="between" align="baseline" gap="2" wrap="wrap">
            <Heading as="h2" size="4" id={`command-group-${group}`}>
              {t(`commands.group.${group}`)}
            </Heading>
            <Text size="2" color="gray">
              {count(ids)}
            </Text>
          </Flex>
          <ul>
            {ids.map((id) => (
              <li key={id} tabIndex={-1}>
                <Code variant="ghost" size="3" weight="bold">
                  /{id}
                </Code>
                <Prose id={`command-purpose-${id}`}>{t(`commands.purpose.${id}`)}</Prose>
                <span id={`command-status-${id}`}>
                  {statusBadge(commandStatus(id, policy, inventory))}
                </span>
                <Switch
                  id={`command-${id}`}
                  size="3"
                  radius="full"
                  aria-label={`/${id}`}
                  aria-describedby={`command-purpose-${id} command-status-${id}`}
                  checked={enabled.includes(id)}
                  disabled={paused}
                  onCheckedChange={(checked) =>
                    onChange({
                      paused,
                      enabled: commandIds.filter((key) =>
                        key === id ? checked : enabled.includes(key),
                      ),
                    })
                  }
                />
              </li>
            ))}
          </ul>
        </Panel>
      ))}
    </Flex>
  )
}
