import { effectivePolicy, type ThinkingLevel, thinkingSchema } from "@narumitw/sumire-policy"
import { AlertDialog, Button, Code, Flex, Grid } from "@radix-ui/themes"
import { useContext, useEffect, useState } from "react"
import type { Inventory, Policy } from "./api.js"
import { t } from "./i18n.js"
import { SectionActive, SectionSelect as Select } from "./sections.js"
import { Prose, SettingsSection, StatusLabel } from "./surfaces.js"

const thinkingKeys = {
  off: "model.thinking.off",
  minimal: "model.thinking.minimal",
  low: "model.thinking.low",
  medium: "model.thinking.medium",
  high: "model.thinking.high",
  xhigh: "model.thinking.xhigh",
  max: "model.thinking.max",
} as const

export function thinkingLabel(level: string): string {
  return Object.hasOwn(thinkingKeys, level)
    ? t(thinkingKeys[level as keyof typeof thinkingKeys])
    : level
}

export function supportedThinking(levels: string[]) {
  return levels.filter((level): level is ThinkingLevel => thinkingSchema.safeParse(level).success)
}

export function botModelOptions(policy: Policy, inventory: Inventory) {
  const allowed = new Set(effectivePolicy(policy).models)
  return inventory.providers.flatMap((provider) =>
    provider.models.flatMap((model) => {
      const ref = `${provider.id}/${model.id}`
      if (!allowed.has(ref)) return []
      const levels = supportedThinking(model.thinking)
      return levels.length ? [{ ref, name: model.name, levels }] : []
    }),
  )
}

/** Choosing a model never adds a permission. Keep the current level if supported. */
export function selectBotModel(policy: Policy, inventory: Inventory, ref: string): Policy {
  const option = botModelOptions(policy, inventory).find((item) => item.ref === ref)
  if (!option) return policy
  const thinking = option.levels.includes(policy.thinking)
    ? policy.thinking
    : option.levels.includes("off")
      ? "off"
      : option.levels[0]
  return thinking ? { ...policy, model: ref, thinking } : policy
}

export function ModelSettings({
  policy,
  saved,
  inventory,
  disabled,
  onChange,
  onProvider,
}: {
  policy: Policy
  saved: Policy
  inventory: Inventory
  disabled: boolean
  onChange(policy: Policy): void
  onProvider(provider: string): void
}) {
  const active = useContext(SectionActive)
  const [clearOpen, setClearOpen] = useState(false)
  useEffect(() => {
    if (!active) setClearOpen(false)
  }, [active])
  const options = botModelOptions(policy, inventory)
  const current = options.find((option) => option.ref === policy.model)
  const unsupported = current && !current.levels.includes(policy.thinking)
  const providerId = policy.model?.split("/")[0]
  const provider = inventory.providers.find((item) => item.id === providerId)
  const changed = saved.model !== policy.model || saved.thinking !== policy.thinking
  const readiness = !policy.model
    ? t("model.notConfigured")
    : !current
      ? t("model.unavailable")
      : !provider?.configured
        ? t("model.authenticationRequired")
        : t("model.configuredLocally")
  const help = !policy.model
    ? t("model.setupRequired")
    : !policy.models.includes(policy.model)
      ? t("model.notAllowed", { model: policy.model })
      : !current
        ? t("model.savedUnavailable")
        : !provider?.configured
          ? t("model.authenticationMissing")
          : t("model.localUnchecked")
  return (
    <SettingsSection
      id="bot-model-settings"
      tabIndex={-1}
      title={t("model.thinkingTitle")}
      description={t("model.botScope")}
    >
      <Grid gap="3" className="grid settings-grid policy-model__controls">
        <label className="form-field" htmlFor="bot-model-selection">
          <span>
            {t("model.botModel")}{" "}
            {saved.model !== policy.model && (
              <StatusLabel tone="warning">{t("selection.changed")}</StatusLabel>
            )}
          </span>
          <Select.Root
            value={policy.model ?? "none"}
            disabled={disabled || !options.length}
            onValueChange={(ref) => onChange(selectBotModel(policy, inventory, ref))}
          >
            <Select.Trigger
              id="bot-model-selection"
              aria-label={t("model.botModel")}
              title={policy.model ?? t("model.notConfigured")}
            />
            <Select.Content>
              {!policy.model && (
                <Select.Item value="none" disabled>
                  {t("model.notConfigured")}
                </Select.Item>
              )}
              {policy.model && !current && (
                <Select.Item value={policy.model} disabled>
                  {t("model.unavailableNamed", { model: policy.model })}
                </Select.Item>
              )}
              {options.map((option) => (
                <Select.Item key={option.ref} value={option.ref} title={option.ref}>
                  {options.some((other) => other.ref !== option.ref && other.name === option.name)
                    ? `${option.name} (${option.ref})`
                    : option.name}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </label>
        <label className="form-field" htmlFor="bot-thinking-selection">
          <span>
            {t("model.thinkingLevel")}{" "}
            {saved.thinking !== policy.thinking && (
              <StatusLabel tone="warning">{t("selection.changed")}</StatusLabel>
            )}
          </span>
          <Select.Root
            value={policy.thinking}
            disabled={disabled || !current}
            onValueChange={(thinking) =>
              onChange({ ...policy, thinking: thinkingSchema.parse(thinking) })
            }
          >
            <Select.Trigger id="bot-thinking-selection" aria-label={t("model.thinkingLevel")} />
            <Select.Content>
              {unsupported && (
                <Select.Item value={policy.thinking} disabled>
                  {t("model.unsupportedThinking", { level: thinkingLabel(policy.thinking) })}
                </Select.Item>
              )}
              {(current?.levels ?? [policy.thinking]).map((level) => (
                <Select.Item key={level} value={level}>
                  {thinkingLabel(level)}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </label>
      </Grid>
      {unsupported && <Prose role="alert">{t("model.chooseThinking")}</Prose>}
      <section
        aria-label={t("model.botSetup")}
        className="provider-readiness"
        data-attention={!current || !provider?.configured || unsupported}
      >
        <div role="status" className="provider-impact-row">
          <Flex gap="2" align="center" wrap="wrap">
            <strong>{provider?.name ?? providerId ?? t("model.noProvider")}</strong>
            {policy.model && <Code>{policy.model}</Code>}
            <StatusLabel tone={!current || !provider?.configured ? "warning" : "neutral"}>
              {readiness}
            </StatusLabel>
          </Flex>
          {changed && <Prose size="2">{t("model.draftSetup")}</Prose>}
          <Prose size="2">{help}</Prose>
        </div>
        {providerId && (
          <Button variant="outline" disabled={disabled} onClick={() => onProvider(providerId)}>
            {t("provider.configure")}
          </Button>
        )}
      </section>
      {policy.model && (
        <AlertDialog.Root open={clearOpen && active} onOpenChange={setClearOpen}>
          <AlertDialog.Trigger>
            <Button variant="ghost" disabled={disabled}>
              {t("model.clear")}
            </Button>
          </AlertDialog.Trigger>
          <AlertDialog.Content
            onCloseAutoFocus={(event) => {
              if (!active) event.preventDefault()
            }}
          >
            <AlertDialog.Title>{t("model.clearTitle")}</AlertDialog.Title>
            <AlertDialog.Description>{t("model.clearDescription")}</AlertDialog.Description>
            <Flex gap="3" mt="4" wrap="wrap">
              <AlertDialog.Cancel>
                <Button variant="soft">{t("selection.cancel")}</Button>
              </AlertDialog.Cancel>
              <AlertDialog.Action>
                <Button onClick={() => onChange({ ...policy, model: null, thinking: "off" })}>
                  {t("model.clearDraft")}
                </Button>
              </AlertDialog.Action>
            </Flex>
          </AlertDialog.Content>
        </AlertDialog.Root>
      )}
    </SettingsSection>
  )
}
