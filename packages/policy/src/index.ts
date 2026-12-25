import { z } from "zod"

export const POLICY_MAX_NAMES = 512

export const commandIds = [
  "start",
  "help",
  "f",
  "t",
  "bash",
  "reset",
  "cancel",
  "id",
  "allow",
  "admin",
] as const
export type CommandId = (typeof commandIds)[number]

function initialSlashCommands() {
  return { paused: false, enabled: [...commandIds] }
}

const slashCommandsSchema = z.strictObject({
  paused: z.boolean(),
  enabled: z
    .array(z.enum(commandIds))
    .max(commandIds.length)
    .refine((ids) => new Set(ids).size === ids.length)
    .transform((ids) => commandIds.filter((id) => ids.includes(id))),
})

export const githubUsernameSchema = z
  .string()
  .min(1)
  .max(39)
  .regex(/^[a-z\d]+(?:-[a-z\d]+)*(?![\s\S])/i)
  .transform((username) => username.toLowerCase())

const names = z
  .array(z.string().min(1).max(256))
  .max(POLICY_MAX_NAMES)
  .refine((v) => new Set(v).size === v.length)
export const thinkingSchema = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"])
export type ThinkingLevel = z.infer<typeof thinkingSchema>
export const providerSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    enabled: z.boolean(),
    baseUrl: z.url().max(2048).optional(),
    api: z
      .enum([
        "openai-completions",
        "openai-responses",
        "anthropic-messages",
        "google-generative-ai",
      ])
      .optional(),
    models: z
      .array(
        z
          .object({
            id: z.string().min(1).max(192),
            name: z.string().min(1).max(192),
            reasoning: z.boolean(),
            image: z.boolean(),
            contextWindow: z.number().int().positive().max(10_000_000),
            maxTokens: z.number().int().positive().max(1_000_000),
          })
          .strict()
          .refine((m) => m.maxTokens <= m.contextWindow),
      )
      .max(128)
      .refine((models) => new Set(models.map((m) => m.id)).size === models.length),
  })
  .strict()
  .refine(
    (p) => !p.baseUrl || Boolean(p.api && p.models.length),
    "Custom endpoints need an API and models",
  )
export const policySchema = z
  .object({
    slashCommands: slashCommandsSchema.default(initialSlashCommands),
    tools: names,
    skills: names.default([]),
    servers: names,
    models: names,
    model: z.string().min(1).max(256).nullable(),
    thinking: thinkingSchema,
    githubNotifications: z
      .object({
        allowedUsernames: z
          .array(githubUsernameSchema)
          .max(1000)
          .refine((usernames) => new Set(usernames).size === usernames.length),
      })
      .strict()
      .default(() => ({ allowedUsernames: [] })),
    privateUsers: z.array(z.number().int().positive().safe()).max(1000),
    groups: z.array(z.number().int().negative().safe()).max(1000),
    pausedChatIds: z.array(z.number().int().safe()).max(2000),
    providers: z
      .array(providerSchema)
      .max(64)
      .refine((v) => new Set(v.map((p) => p.id)).size === v.length),
  })
  .strict()
  .refine(({ pausedChatIds, privateUsers, groups }) => {
    const approved = new Set([...privateUsers, ...groups])
    return (
      new Set(pausedChatIds).size === pausedChatIds.length &&
      pausedChatIds.every((id) => approved.has(id))
    )
  }, "Paused chats must be distinct, approved chat IDs")

export type Policy = z.infer<typeof policySchema>
export type ProviderSettings = z.infer<typeof providerSchema>

export function initialPolicy(): Policy {
  return {
    slashCommands: initialSlashCommands(),
    tools: [],
    skills: [],
    servers: [],
    models: [],
    model: null,
    thinking: "off",
    githubNotifications: { allowedUsernames: [] },
    privateUsers: [],
    groups: [],
    pausedChatIds: [],
    providers: [],
  }
}

export function isChatApproved(policy: Policy, chatId: number): boolean {
  return (chatId > 0 ? policy.privateUsers : policy.groups).includes(chatId)
}

export function isChatAllowed(policy: Policy, chatId: number): boolean {
  return isChatApproved(policy, chatId) && !policy.pausedChatIds.includes(chatId)
}

export function effectivePolicy(policy: Policy) {
  const models = policy.models.filter((ref) => {
    const provider = policy.providers.find((p) => p.id === ref.split("/")[0])
    return provider?.enabled !== false
  })
  return {
    tools: policy.tools,
    skills: policy.skills,
    servers: policy.servers,
    models,
    model: policy.model && models.includes(policy.model) ? policy.model : null,
    thinking: policy.thinking,
  }
}

export function validateReferences(policy: Policy): void {
  if (policy.model && !policy.models.includes(policy.model))
    throw new Error(
      `Model "${policy.model}" is not in Allowed models. Add it or change the bot model in Model Providers.`,
    )
  for (const p of policy.providers) {
    if (!p.enabled && policy.models.some((ref) => ref.startsWith(`${p.id}/`)))
      throw new Error("Provider is still referenced; replace its models first")
  }
}
