import path from "node:path"

import { validateThreeProjectBaseDomain } from "@narumitw/sumire-three-projects/domain"
import { z } from "zod"
import type { AdminConfig } from "../admin/auth.js"

const optionalString = z.preprocess((value) => {
  if (typeof value !== "string") return value
  const normalized = value.trim()
  return normalized || undefined
}, z.string().optional())

const optionalTelegramUserId = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z
    .string()
    .trim()
    .regex(/^[1-9]\d*$/u)
    .transform(Number)
    .pipe(z.number().int().max(Number.MAX_SAFE_INTEGER))
    .optional(),
)

export const vmBackendSchema = optionalString.pipe(z.literal("qemu").default("qemu"))

const environmentSchema = z.object({
  BOT_TOKEN: z.string().default(""),
  BOT_ADMIN_ID: optionalTelegramUserId,
  BOT_VM_BACKEND: vmBackendSchema,
  LOGFIRE_TOKEN: optionalString,
  ADMIN_ORIGIN: optionalString,
  THREE_PROJECTS_BASE_DOMAIN: optionalString,
  ADMIN_PORT: z.unknown().optional(),
  ADMIN_HOST: optionalString.transform((value) => value ?? "127.0.0.1"),
})

export interface Settings {
  admin: AdminConfig
  threeProjectsBaseDomain?: string
  projectRoot: string
  botWorkdir: string
  botToken: string
  botAdminId: number
  botMcpConfigPath: string
  botCodemodeTimeoutSeconds: number
  botMaxConsecutiveRepliesToBots: number
  botGroupPassiveContextEnabled: boolean
  botSkillsDir: string
  botEnabledSkills: ReadonlySet<string>
  botSystemPromptPath: string
  botSoulPath: string
  botSoulRequired: boolean
  botSoulMaxChars: number
  botDocumentInputEnabled: boolean
  botDocumentMaxBytes: number
  botDocumentMaxMarkdownChars: number
  botDocumentConversionTimeoutSeconds: number
  botDocumentMaxConcurrentConversions: number
  botReplyTreeEnabled: boolean
  botReplyTreeMaxRecordsPerChat: number
  botReplyTreeMaxIndexBytes: number
  botUrlTimeoutSeconds: number
  botUrlContentTimeoutSeconds: number
  botUrlMaxExtractedChars: number
  botUrlAllowedSchemes: ReadonlySet<string>
  botSessionLogDir: string
  botAgentMaxAttempts: number
  botAgentRetryBaseDelaySeconds: number
  botAgentContextTokenBudget: number
  botAgentCompactionTriggerRatio: number
  botImageInputEnabled: boolean
  botChannelImageInputEnabled: boolean
  botImageMaxBytes: number
  botAudioInputEnabled: boolean
  botAudioMaxBytes: number
  botAudioMaxDurationSeconds: number
  botAudioTranscriptionTimeoutSeconds: number
  botAudioMaxTranscriptChars: number
  logfireToken?: string
  morselUrl: string
  morselMode: "disabled" | "rich_only" | "smart"
  morselLongReplyThreshold: number
  morselShareExpiresInSeconds: number
  morselTelegramInstantView: boolean
  morselTimeoutSeconds: number
}

function siteSuffix(host: string): string {
  return host.toLowerCase().replace(/\.$/u, "").split(".").slice(-2).join(".")
}

export function loadSettings(
  environment: NodeJS.ProcessEnv = process.env,
  projectRoot = process.cwd(),
  workdir = projectRoot,
): Settings {
  const parsed = environmentSchema.parse(environment)
  const root = path.resolve(projectRoot)
  if (!parsed.BOT_ADMIN_ID) throw new Error("BOT_ADMIN_ID is required")
  const port = z.coerce.number().int().min(1).max(65535).default(17465).parse(parsed.ADMIN_PORT)
  const origin = new URL(parsed.ADMIN_ORIGIN ?? `http://localhost:${port}`)
  if (
    (parsed.ADMIN_ORIGIN &&
      (origin.protocol !== "https:" || origin.origin !== parsed.ADMIN_ORIGIN)) ||
    origin.username ||
    origin.password
  )
    throw new Error("ADMIN_ORIGIN must be an HTTPS origin without a trailing slash")
  const admin: AdminConfig = {
    origin: origin.origin,
    port,
    host: parsed.ADMIN_HOST,
    assets: path.join(root, "apps/web/dist"),
  }
  const threeProjectsBaseDomain = parsed.THREE_PROJECTS_BASE_DOMAIN
    ? validateThreeProjectBaseDomain(parsed.THREE_PROJECTS_BASE_DOMAIN)
    : undefined
  // Conservatively reject a shared final two-label suffix, even under a multi-label registry.
  if (
    threeProjectsBaseDomain &&
    siteSuffix(threeProjectsBaseDomain) === siteSuffix(origin.hostname)
  )
    throw new Error(
      "THREE_PROJECTS_BASE_DOMAIN must not share the administration site's DNS suffix",
    )
  return {
    admin,
    ...(threeProjectsBaseDomain ? { threeProjectsBaseDomain } : {}),
    projectRoot: root,
    botWorkdir: path.resolve(workdir),
    botToken: parsed.BOT_TOKEN,
    botMcpConfigPath: path.join(root, "mcp.json"),
    // Leave room for a full URL load plus resource cleanup inside Codemode.
    botCodemodeTimeoutSeconds: 3_660,
    botAdminId: parsed.BOT_ADMIN_ID,
    botMaxConsecutiveRepliesToBots: 1,
    botGroupPassiveContextEnabled: true,
    botSkillsDir: path.resolve(root, "skills"),
    botEnabledSkills: new Set<string>(),
    botSystemPromptPath: path.resolve(root, "instructions/APPEND_SYSTEM.md"),
    botSoulPath: path.resolve(root, "instructions/SOUL.md"),
    botSoulRequired: false,
    botSoulMaxChars: 8_000,
    botDocumentInputEnabled: true,
    botDocumentMaxBytes: 20_000_000,
    botDocumentMaxMarkdownChars: 50_000,
    botDocumentConversionTimeoutSeconds: 30,
    botDocumentMaxConcurrentConversions: 2,
    botReplyTreeEnabled: true,
    botReplyTreeMaxRecordsPerChat: 1_000,
    botReplyTreeMaxIndexBytes: 1_000_000,
    botUrlTimeoutSeconds: 15,
    botUrlContentTimeoutSeconds: 3_600,
    botUrlMaxExtractedChars: 12_000,
    botUrlAllowedSchemes: new Set(["http", "https"]),
    botSessionLogDir: path.resolve(root, ".telegramagent/sessions"),
    botAgentMaxAttempts: 3,
    botAgentRetryBaseDelaySeconds: 1,
    botAgentContextTokenBudget: 100_000,
    botAgentCompactionTriggerRatio: 0.8,
    botImageInputEnabled: true,
    botChannelImageInputEnabled: true,
    botImageMaxBytes: 8_000_000,
    botAudioInputEnabled: true,
    botAudioMaxBytes: 20_000_000,
    botAudioMaxDurationSeconds: 600,
    botAudioTranscriptionTimeoutSeconds: 180,
    botAudioMaxTranscriptChars: 12_000,
    ...(parsed.LOGFIRE_TOKEN ? { logfireToken: parsed.LOGFIRE_TOKEN } : {}),
    morselUrl: "https://morsel.narumi.dev/",
    morselMode: "smart",
    morselLongReplyThreshold: 1_000,
    morselShareExpiresInSeconds: 2_592_000,
    morselTelegramInstantView: true,
    morselTimeoutSeconds: 12,
  }
}
