import type { Policy } from "./api.js"
import { type MessageKey, t } from "./i18n.js"

export type RecoveryChoice = "saved" | "draft"
export type RecoveryChange = {
  id: string
  label: string
  saved: unknown
  draft: unknown
  state: "draft" | "saved" | "conflict"
}

/** Compare JSON policy values without depending on object property insertion order. */
function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && equal(left[key], right[key]))
  )
}

const fields = {
  tools: "policy.field.tools",
  skills: "policy.field.skills",
  servers: "policy.field.servers",
  models: "policy.field.models",
  model: "policy.field.model",
  thinking: "policy.field.thinking",
  providers: "policy.recovery.providers",
  githubNotifications: "policy.recovery.github",
} as const satisfies Record<
  Exclude<keyof Policy, "privateUsers" | "groups" | "pausedChatIds" | "slashCommands">,
  MessageKey
>

/** Recover approvals and their pauses together so a concurrent revocation cannot leave an orphaned pause. */
function access(policy: Policy, scope: "privateUsers" | "groups") {
  return {
    approved: policy[scope],
    paused: policy.pausedChatIds.filter((id) => (scope === "privateUsers" ? id > 0 : id < 0)),
  }
}

/** Reapply only non-overlapping edits. Lists are atomic, never unioned. */
export function recoverPolicy(
  base: Policy,
  draft: Policy,
  latest: Policy,
  choices: Readonly<Record<string, RecoveryChoice>> = {},
  submitted: Policy = draft,
) {
  const changes: RecoveryChange[] = []
  let unresolved = 0
  const choose = <T>(id: string, label: string, before: T, local: T, saved: T, attempted: T): T => {
    // An edit made after submission remains intentional even if it restores the original value.
    if (equal(before, local) && equal(attempted, local)) return structuredClone(saved)
    const state = equal(local, saved) ? "saved" : equal(before, saved) ? "draft" : "conflict"
    changes.push({ id, label, saved: structuredClone(saved), draft: structuredClone(local), state })
    if (state === "saved") return structuredClone(saved)
    if (state === "draft") return structuredClone(local)
    if (!choices[id]) unresolved++
    return structuredClone(choices[id] === "draft" ? local : saved)
  }
  const policy = structuredClone(latest)
  const recoverField = <K extends keyof typeof fields>(key: K) => {
    policy[key] = choose(key, t(fields[key]), base[key], draft[key], latest[key], submitted[key])
  }
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) recoverField(key)
  const recoverCommands = <K extends keyof Policy["slashCommands"]>(key: K) => {
    policy.slashCommands[key] = choose(
      `slashCommands.${key}`,
      t(key === "paused" ? "commands.pause" : "nav.slashCommands"),
      base.slashCommands[key],
      draft.slashCommands[key],
      latest.slashCommands[key],
      submitted.slashCommands[key],
    )
  }
  recoverCommands("paused")
  recoverCommands("enabled")
  policy.pausedChatIds = []
  for (const key of ["privateUsers", "groups"] as const) {
    const { approved, paused } = choose(
      key,
      t(key === "privateUsers" ? "policy.scope.privateUsers" : "policy.scope.groups"),
      access(base, key),
      access(draft, key),
      access(latest, key),
      access(submitted, key),
    )
    policy[key] = approved
    policy.pausedChatIds.push(...paused)
  }
  return { policy, changes, unresolved }
}
