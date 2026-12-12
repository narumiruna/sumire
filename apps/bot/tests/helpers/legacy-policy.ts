import { initialPolicy, type Policy } from "@narumitw/sumire-policy"
import type { AdminStore } from "../../src/admin/store.js"

export const inherited = {
  tools: null,
  skills: null,
  servers: null,
  models: null,
  model: null,
  thinking: null,
}

type Selection = { [K in keyof typeof inherited]: Policy[K] | null }

/** Encode a v5 row without passing legacy settings through the current write API. */
export function legacyPolicy(policy = initialPolicy()) {
  const { pausedChatIds, model, thinking, ...common } = policy
  const chats: Record<string, Selection & { enabled: boolean }> = {}
  for (const id of pausedChatIds) chats[String(id)] = { ...inherited, enabled: false }
  const defaults: Selection = {
    tools: policy.tools,
    skills: policy.skills,
    servers: policy.servers,
    models: policy.models,
    model,
    thinking,
  }
  return { ...common, defaults, chats }
}

export function seedLegacyPolicy(
  store: AdminStore,
  policy = legacyPolicy(store.snapshot().policy),
) {
  store.db.prepare("UPDATE settings SET policy=? WHERE id=1").run(JSON.stringify(policy))
}
