import {
  effectivePolicy,
  type Policy,
  policySchema,
  validateReferences,
} from "@narumitw/sumire-policy"
import { z } from "zod"

// Only the database upgrade can accept selections, never the settings API.
const fields = policySchema.shape
const selection = z.strictObject({
  tools: fields.tools.nullable(),
  skills: fields.skills.unwrap().nullable().default(null),
  servers: fields.servers.nullable(),
  models: fields.models.nullable(),
  model: fields.model,
  thinking: fields.thinking.nullable(),
})
const legacyPolicy = z.strictObject({
  tools: fields.tools,
  skills: fields.skills,
  servers: fields.servers,
  models: fields.models,
  defaults: selection,
  githubNotifications: fields.githubNotifications,
  slashCommands: fields.slashCommands,
  privateUsers: fields.privateUsers,
  groups: fields.groups,
  providers: fields.providers,
  chats: z
    .record(
      z
        .string()
        .regex(/^-?[1-9]\d*$/)
        .refine((id) => Number.isSafeInteger(Number(id)) && String(Number(id)) === id),
      selection.extend({ enabled: z.boolean() }),
    )
    .refine((chats) => Object.keys(chats).length <= 1000),
})

export function migrateSharedPolicy(input: unknown) {
  const old = legacyPolicy.parse(input)
  const { defaults, chats, ...metadata } = old
  const keys = ["tools", "skills", "servers", "models"] as const
  const policy: Policy = {
    ...metadata,
    model: defaults.model,
    thinking: defaults.thinking ?? "off",
    pausedChatIds: [],
  }
  for (const key of keys) {
    const available = new Set(old[key])
    policy[key] = (defaults[key] ?? []).filter((name) => available.has(name))
  }
  const shared = effectivePolicy(policy)
  policy.models = shared.models
  policy.model = shared.model
  const availableModels = new Set(effectivePolicy({ ...policy, models: old.models }).models)
  let newlyPaused = 0
  for (const id of new Set([...old.privateUsers, ...old.groups])) {
    const chat = chats[String(id)]
    if (!chat) continue
    if (!chat.enabled) {
      policy.pausedChatIds.push(id)
      continue
    }
    // Shared lists already respect the old ceiling. Only an explicit override can be narrower.
    const gainsAccess = keys.some((key) => {
      if (!chat[key]) return false
      const allowed = new Set(chat[key])
      return shared[key].some((name) => !allowed.has(name))
    })
    const model = chat.model ?? defaults.model
    const oldModel =
      model && availableModels.has(model) && (chat.models ?? defaults.models)?.includes(model)
        ? model
        : null
    if (gainsAccess || shared.model !== oldModel) {
      policy.pausedChatIds.push(id)
      newlyPaused++
    }
  }
  validateReferences(policy)
  const known = (key: "tools" | "skills") =>
    new Set([
      ...old[key],
      ...(defaults[key] ?? []),
      ...Object.values(chats).flatMap((chat) => chat[key] ?? []),
    ])
  return {
    policy: policySchema.parse(policy),
    newlyPaused,
    tools: known("tools"),
    skills: known("skills"),
  }
}
