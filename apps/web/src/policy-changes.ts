import { type CommandId, commandIds } from "@narumitw/sumire-policy"
import type { Inventory, Policy, ProviderSettings, Snapshot } from "./api.js"
import { t } from "./i18n.js"
import type { EditorTarget } from "./navigation.js"

export type PolicyChange = { label: string; targets: EditorTarget[] }

/** Approval alone never resumes a paused chat. Revocation also removes its pause. */
export function withChatAccess(policy: Policy, id: number, allowed: boolean): Policy {
  if (!Number.isSafeInteger(id) || id === 0) throw new Error(t("policy.invalidTelegramId"))
  const key = id > 0 ? "privateUsers" : "groups"
  return {
    ...policy,
    [key]: allowed
      ? [...new Set([...policy[key], id])]
      : policy[key].filter((value) => value !== id),
    pausedChatIds: allowed
      ? policy.pausedChatIds
      : policy.pausedChatIds.filter((value) => value !== id),
  }
}

const different = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b)
function listDelta(before: readonly string[], after: readonly string[]) {
  const saved = new Set(before)
  const draft = new Set(after)
  const added = after.filter((value) => !saved.has(value)).length
  const removed = before.filter((value) => !draft.has(value)).length
  return { added, removed }
}

export type McpGateImpact = {
  server: string
  allowed: boolean
  /** Undefined means discovery is unavailable, not that no tools changed. */
  tools: string[] | undefined
}

/** A changed gate can only grant tools when opened, or revoke them when closed. */
export function mcpGateImpacts(
  saved: Policy,
  draft: Policy,
  mcp: Inventory["mcp"],
  snapshot: Pick<Snapshot, "revision" | "applied" | "status">,
): McpGateImpact[] {
  const savedServers = new Set(saved.servers)
  const draftServers = new Set(draft.servers)
  const savedTools = new Set(saved.tools)
  const draftTools = new Set(draft.tools)
  const inventory = new Map<string, string[]>()
  if (snapshot.status === "applied" && snapshot.applied === snapshot.revision) {
    for (const { name, tools, observation } of mcp) {
      if (observation?.state === "succeeded" && observation.revision === snapshot.revision)
        inventory.set(name, tools)
    }
  }
  const impacts: McpGateImpact[] = []
  for (const server of new Set([...savedServers, ...draftServers])) {
    const wasAllowed = savedServers.has(server)
    const allowed = draftServers.has(server)
    if (wasAllowed === allowed) continue
    const known = inventory.get(server)
    const tools =
      known &&
      [...new Set(known)].filter(
        (name) => (wasAllowed && savedTools.has(name)) !== (allowed && draftTools.has(name)),
      )
    impacts.push({ server, allowed, tools })
  }
  return impacts
}

const sharedFields = [
  ["tools", "policy.field.tools", "Tool permissions", "#default-tool-permissions"],
  ["skills", "policy.field.skills", "Skills", "#skill-search"],
  ["servers", "policy.field.servers", "Tool permissions", "#default-tool-permissions"],
  ["models", "policy.field.models", "Model Providers", "#model-availability"],
  ["model", "policy.field.model", "Model Providers", "#bot-model-selection"],
  ["thinking", "policy.field.thinking", "Model Providers", "#bot-thinking-selection"],
] as const

/** Count a revoked pause as one revocation, never as a separate reactivation. */
function accessChanges(saved: Policy, draft: Policy) {
  const paused = new Set(saved.pausedChatIds)
  const nextPaused = new Set(draft.pausedChatIds)
  const changes = []
  for (const key of ["privateUsers", "groups"] as const) {
    const scope = key === "privateUsers" ? "policy.scope.privateUsers" : "policy.scope.groups"
    const before = new Set(saved[key])
    const after = new Set(draft[key])
    for (const id of after) {
      if (!before.has(id)) {
        changes.push({
          id,
          scope,
          action: nextPaused.has(id) ? "policy.access.approvePaused" : "policy.access.approve",
        } as const)
      } else if (paused.has(id) !== nextPaused.has(id)) {
        changes.push({
          id,
          scope,
          action: nextPaused.has(id) ? "policy.access.pause" : "policy.access.resume",
        } as const)
      }
    }
    for (const id of before)
      if (!after.has(id)) changes.push({ id, scope, action: "policy.access.revoke" } as const)
  }
  return changes
}

function commandChanges(saved: Policy["slashCommands"], draft: Policy["slashCommands"]) {
  const changes: PolicyChange[] = []
  const impact = (id: CommandId) =>
    id === "allow" || id === "admin" || id === "cancel" ? t(`commands.impact.${id}`) : ""
  if (saved.paused !== draft.paused) {
    const warnings = draft.paused ? draft.enabled.map(impact).filter(Boolean) : []
    changes.push({
      label: [t(draft.paused ? "commands.pause" : "commands.resume"), warnings.join(" ")]
        .filter(Boolean)
        .join(" — "),
      targets: [{ page: "Slash commands", selector: "#command-pause" }],
    })
  }
  for (const id of commandIds) {
    const selected = draft.enabled.includes(id)
    if (selected === saved.enabled.includes(id)) continue
    changes.push({
      label: selected
        ? t("commands.enable", { id })
        : [t("commands.disable", { id }), impact(id)].filter(Boolean).join(" — "),
      targets: [{ page: "Slash commands", selector: `#command-${id}` }],
    })
  }
  return changes
}

function providerChanges(saved: ProviderSettings[], draft: ProviderSettings[]): string[] {
  const fields = new Set<string>()
  for (const id of new Set([...saved, ...draft].map((provider) => provider.id))) {
    const before = saved.find((provider) => provider.id === id)
    const after = draft.find((provider) => provider.id === id)
    if (!before) fields.add(t("policy.provider.added"))
    if (!after) fields.add(t("policy.provider.removed"))
    for (const [key, label] of [
      ["enabled", "policy.field.enabled"],
      ["baseUrl", "policy.field.baseUrl"],
      ["api", "policy.field.api"],
    ] as const)
      if (different(before?.[key], after?.[key])) fields.add(t(label))
    if (different(before?.models, after?.models)) {
      const models = new Set([...(before?.models ?? []), ...(after?.models ?? [])].map((m) => m.id))
      const changed = [
        ["id", "policy.field.modelId"],
        ["name", "policy.field.name"],
        ["reasoning", "policy.field.reasoning"],
        ["image", "policy.field.image"],
        ["contextWindow", "policy.field.contextWindow"],
        ["maxTokens", "policy.field.maxTokens"],
      ] as const
      const labels = changed
        .filter(([key]) =>
          [...models].some((model) =>
            different(
              before?.models.find((m) => m.id === model)?.[key],
              after?.models.find((m) => m.id === model)?.[key],
            ),
          ),
        )
        .map(([, label]) => t(label))
      if (
        labels.length ||
        different(
          before?.models.map((model) => model.id),
          after?.models.map((model) => model.id),
        )
      ) {
        const detail =
          labels.join(t("policy.listSeparator")) ||
          (before && after ? t("policy.provider.entryOrder") : "")
        fields.add(
          detail
            ? t("policy.provider.modelDetails", { detail })
            : t("policy.provider.modelDefinitions"),
        )
      }
    }
  }
  if (
    saved.length === draft.length &&
    saved.every((provider) => draft.some((p) => p.id === provider.id)) &&
    different(
      saved.map((provider) => provider.id),
      draft.map((provider) => provider.id),
    )
  )
    fields.add(t("policy.provider.order"))
  return [...fields]
}

/** Describe policy-only fields and impact without including selection or endpoint values. */
export function policyChangeEntries(saved: Policy, draft: Policy): PolicyChange[] {
  const changes: PolicyChange[] = accessChanges(saved, draft).map(({ id, scope, action }) => ({
    label: t(action, { scope: t(scope), id }),
    targets: [{ page: "Chats", selector: "#chat-access-management" }],
  }))
  changes.push(...commandChanges(saved.slashCommands, draft.slashCommands))
  for (const [before, after, action] of [
    [saved.githubNotifications.allowedUsernames, draft.githubNotifications.allowedUsernames, "add"],
    [
      draft.githubNotifications.allowedUsernames,
      saved.githubNotifications.allowedUsernames,
      "remove",
    ],
  ] as const)
    for (const username of after)
      if (!before.includes(username))
        changes.push({
          label: t(action === "add" ? "policy.github.add" : "policy.github.remove", { username }),
          targets: [{ page: "GitHub mentions", selector: "#github-mention-authors" }],
        })
  for (const [key, field, page, selector] of sharedFields) {
    const targets = [{ page, selector }]
    if (key === "model" || key === "thinking") {
      if (saved[key] !== draft[key])
        changes.push({ label: t("policy.shared.changed", { field: t(field) }), targets })
    } else {
      const delta = listDelta(saved[key], draft[key])
      if (delta.added || delta.removed)
        changes.push({ label: t("policy.shared.list", { field: t(field), ...delta }), targets })
    }
  }
  const providers = providerChanges(saved.providers, draft.providers)
  if (providers.length)
    changes.push({
      label: t("policy.provider.changed", { fields: providers.join(t("policy.listSeparator")) }),
      targets: [{ page: "Model Providers", selector: "#endpoint-provider-id" }],
    })
  return changes
}

/** Count edited fields and changed list memberships, not grouped review summaries. */
export function policyChangeCount(saved: Policy, draft: Policy): number {
  const listCount = (before: readonly string[], after: readonly string[]) => {
    const { added, removed } = listDelta(before, after)
    return added + removed
  }
  let count = accessChanges(saved, draft).length
  count += Number(saved.slashCommands.paused !== draft.slashCommands.paused)
  count += listCount(saved.slashCommands.enabled, draft.slashCommands.enabled)
  count += listCount(
    saved.githubNotifications.allowedUsernames,
    draft.githubNotifications.allowedUsernames,
  )
  for (const [key] of sharedFields)
    count +=
      key === "model" || key === "thinking"
        ? Number(saved[key] !== draft[key])
        : listCount(saved[key], draft[key])
  for (const id of new Set(
    [...saved.providers, ...draft.providers].map((provider) => provider.id),
  )) {
    const before = saved.providers.find((provider) => provider.id === id)
    const after = draft.providers.find((provider) => provider.id === id)
    if (!before || !after) {
      count++
      continue
    }
    for (const key of ["enabled", "baseUrl", "api"] as const)
      count += Number(different(before[key], after[key]))
    for (const modelId of new Set([...before.models, ...after.models].map((model) => model.id))) {
      const oldModel = before.models.find((model) => model.id === modelId)
      const newModel = after.models.find((model) => model.id === modelId)
      if (!oldModel || !newModel) {
        count++
        continue
      }
      for (const key of ["name", "reasoning", "image", "contextWindow", "maxTokens"] as const)
        count += Number(different(oldModel[key], newModel[key]))
    }
    if (
      before.models.length === after.models.length &&
      before.models.every((model) => after.models.some((item) => item.id === model.id))
    )
      count += Number(
        different(
          before.models.map((model) => model.id),
          after.models.map((model) => model.id),
        ),
      )
  }
  if (
    saved.providers.length === draft.providers.length &&
    saved.providers.every((provider) => draft.providers.some((item) => item.id === provider.id))
  )
    count += Number(
      different(
        saved.providers.map((provider) => provider.id),
        draft.providers.map((provider) => provider.id),
      ),
    )
  return count
}

export function policyChanges(saved: Policy, draft: Policy): string[] {
  return policyChangeEntries(saved, draft).map((change) => change.label)
}
