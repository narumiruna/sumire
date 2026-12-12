import { Button, Checkbox, Flex, TextField } from "@radix-ui/themes"
import { useId, useState } from "react"
import { t } from "./i18n.js"
import { SectionSelect as Select } from "./sections.js"
import { Panel, Prose } from "./surfaces.js"

export function Check({
  id: providedId,
  label,
  checked,
  onChange,
  disabled = false,
  visibleLabel,
}: {
  id?: string
  label: string
  visibleLabel?: string
  checked: boolean
  disabled?: boolean
  onChange(value: boolean): void
}) {
  const generatedId = useId()
  const id = providedId ?? generatedId
  return (
    <label className="check" htmlFor={id}>
      <Checkbox
        id={id}
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(v) => onChange(v === true)}
      />
      {visibleLabel ?? label}
    </label>
  )
}
export function Field({
  label,
  value,
  onChange,
  secret = false,
  id: providedId,
}: {
  id?: string
  label: string
  value: string
  onChange(value: string): void
  secret?: boolean
}) {
  const generatedId = useId()
  const id = providedId ?? generatedId
  return (
    <label className="form-field" htmlFor={id}>
      {label}
      <TextField.Root
        id={id}
        type={secret ? "password" : "text"}
        value={value}
        autoComplete={secret ? "new-password" : "off"}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  )
}
export function ModelAvailability({
  saved,
  value,
  onChange,
}: {
  saved: string[]
  value: string[]
  onChange(value: string[]): void
}) {
  // Include removed models so administrators can undo removals after reopening the editor.
  const options = [...new Set([...saved, ...value])]
  return (
    <Panel as="fieldset" className="policy-list">
      <legend>{t("selection.globallyAvailableModels")}</legend>
      {options.length === 0 ? (
        <Prose size="2" color="gray" className="empty-state">
          {t("selection.noGlobalOptions")}
        </Prose>
      ) : (
        <Flex direction="column" gap="2" className="policy-list__options">
          {options.map((ref) => (
            <Check
              key={ref}
              label={ref}
              checked={value.includes(ref)}
              onChange={(checked) =>
                onChange(checked ? [...value, ref] : value.filter((name) => name !== ref))
              }
            />
          ))}
        </Flex>
      )}
    </Panel>
  )
}
export function SecretFields({
  onChange,
  onPending,
}: {
  onPending(value: boolean): void
  onChange(value: { scope: "env" | "headers"; name: string; value: string }): void
}) {
  const [name, setName] = useState("")
  const [value, setValue] = useState("")
  const [scope, setScope] = useState<"env" | "headers">("env")
  return (
    <Panel as="fieldset">
      <legend>{t("selection.secretReplacement")}</legend>
      <Prose size="2">{t("selection.secretHelp")}</Prose>
      <label htmlFor="secret-scope">
        {t("selection.fieldMap")}
        <Select.Root value={scope} onValueChange={(v) => setScope(v as "env" | "headers")}>
          <Select.Trigger id="secret-scope" aria-label={t("selection.fieldMap")} />
          <Select.Content>
            <Select.Item value="env">{t("selection.environment")}</Select.Item>
            <Select.Item value="headers">{t("selection.headers")}</Select.Item>
          </Select.Content>
        </Select.Root>
      </label>
      <Field
        id="secret-name"
        label={t("selection.secretName")}
        value={name}
        onChange={(v) => {
          setName(v)
          onPending(Boolean(v || value))
        }}
      />
      <Field
        secret
        label={t("selection.secretValue")}
        value={value}
        onChange={(v) => {
          setValue(v)
          onPending(Boolean(v || name))
        }}
      />
      <Button
        variant="soft"
        disabled={!name || !value}
        onClick={() => {
          onChange({ scope, name, value })
          onPending(false)
          setName("")
          setValue("")
        }}
      >
        {t("selection.stageSecret")}
      </Button>
      {(name || value) && (
        <Button
          variant="soft"
          onClick={() => {
            setName("")
            setValue("")
            onPending(false)
          }}
        >
          {t("selection.clearSecret")}
        </Button>
      )}
    </Panel>
  )
}
