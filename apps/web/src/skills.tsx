import { Button, Code, Dialog, Flex, Heading } from "@radix-ui/themes"
import { useContext, useEffect, useState } from "react"
import type { Inventory, Policy } from "./api.js"
import { t } from "./i18n.js"
import { Check, Field } from "./policy-editors.js"
import { SectionActive } from "./sections.js"
import { Disclosure, Prose, StatusLabel, TableToolbar } from "./surfaces.js"

export function skillNames(policy: Policy, saved: Policy, inventory: Inventory): string[] {
  return [
    ...new Set([
      ...(inventory.skills ?? []).map((skill) => skill.name),
      ...policy.skills,
      ...saved.skills,
    ]),
  ].sort((a, b) => a.localeCompare(b))
}

export function skillPurpose(description: string) {
  const text = description.replace(/\s+/g, " ").trim()
  const sentence = text.match(/^.*?[.!?](?:\s|$)/)?.[0].trim() ?? text
  const summary = sentence.length > 140 ? `${sentence.slice(0, 139).trimEnd()}…` : sentence
  return { summary, shortened: summary !== text }
}

export function Skills({
  policy,
  saved,
  inventory,
  onChange,
}: {
  policy: Policy
  saved: Policy
  inventory: Inventory
  onChange(policy: Policy): void
}) {
  const [query, setQuery] = useState("")
  const active = useContext(SectionActive)
  const [maintenanceOpen, setMaintenanceOpen] = useState(false)
  useEffect(() => {
    if (!active) setMaintenanceOpen(false)
  }, [active])
  const names = skillNames(policy, saved, inventory)
  const inventoryKnown = inventory.skills !== undefined
  const metadata = new Map((inventory.skills ?? []).map((skill) => [skill.name, skill]))
  const visible = names.filter((name) =>
    `${name} ${metadata.get(name)?.description ?? ""}`.toLowerCase().includes(query.toLowerCase()),
  )
  return (
    <Flex id="default-skills" tabIndex={-1} direction="column" gap="4" className="skills-workspace">
      <Flex gap="3" align="start" justify="between" wrap="wrap">
        <Prose>{t("skill.intro")}</Prose>
        <Dialog.Root open={maintenanceOpen && active} onOpenChange={setMaintenanceOpen}>
          <Dialog.Trigger>
            <Button id="skill-maintenance" variant="soft">
              {t("skill.installation")}
            </Button>
          </Dialog.Trigger>
          <Dialog.Content
            maxWidth="560px"
            onCloseAutoFocus={(event) => {
              if (!active) event.preventDefault()
            }}
          >
            <Dialog.Title>{t("skill.installation")}</Dialog.Title>
            <Dialog.Description>{t("skill.installationDescription")}</Dialog.Description>
            <Prose>{t("skill.installationHelp")}</Prose>
            <Flex justify="end" mt="4">
              <Dialog.Close>
                <Button variant="soft">{t("selection.close")}</Button>
              </Dialog.Close>
            </Flex>
          </Dialog.Content>
        </Dialog.Root>
      </Flex>
      <TableToolbar>
        <Field id="skill-search" label={t("skill.search")} value={query} onChange={setQuery} />
        <Prose size="2" role="status">
          {t("skill.count", { visible: visible.length, total: names.length })}
        </Prose>
      </TableToolbar>
      {inventory.skills === undefined && <Prose role="status">{t("skill.inventoryUnknown")}</Prose>}
      {!visible.length && (
        <Prose className="empty-state">
          {names.length
            ? t("skill.noMatches")
            : inventoryKnown
              ? t("skill.noLoaded")
              : t("skill.noRetained")}
        </Prose>
      )}
      {visible.map((name) => {
        const skill = metadata.get(name)
        const { summary, shortened } = skillPurpose(skill?.description ?? "")
        const enabled = policy.skills.includes(name)
        const pending = enabled !== saved.skills.includes(name)
        return (
          <section key={name} aria-label={t("skill.named", { name })} className="skill-row">
            <div className="skill-identity">
              <Heading as="h3" size="3">
                <Code variant="ghost">{name}</Code>
              </Heading>
              <Prose
                size="2"
                color="gray"
                className={shortened ? "summary-description" : undefined}
              >
                {skill
                  ? summary || t("skill.noDescription")
                  : inventoryKnown
                    ? t("skill.notInInventory")
                    : t("skill.loadedUnknown")}
              </Prose>
              {shortened && (
                <Disclosure title={t("skill.fullDescription")}>
                  <Prose size="2">{skill?.description}</Prose>
                </Disclosure>
              )}
            </div>
            <Check
              label={t("skill.enableNamed", { name })}
              visibleLabel={t("skill.enable")}
              checked={enabled}
              onChange={(checked) =>
                onChange({
                  ...policy,
                  skills: checked
                    ? [...policy.skills, name]
                    : policy.skills.filter((value) => value !== name),
                })
              }
            />
            <Flex direction="column" align="start" gap="2">
              {skill ? (
                <StatusLabel tone={enabled ? "success" : "neutral"}>
                  {t(enabled ? "settings.enabled" : "settings.disabled")}
                </StatusLabel>
              ) : (
                <StatusLabel tone="warning">
                  {t(inventoryKnown ? "skill.notLoaded" : "skill.inventoryUnavailable")}
                </StatusLabel>
              )}
              {pending && <StatusLabel tone="warning">{t("selection.pendingChange")}</StatusLabel>}
            </Flex>
          </section>
        )
      })}
    </Flex>
  )
}
