import type { TelegramMode, TelegramTransportStatus } from "@narumitw/sumire-contracts"
import { Button, Callout, Flex, Text } from "@radix-ui/themes"
import { useCallback, useEffect, useRef, useState } from "react"
import { ApiError, request } from "./api.js"
import { type MessageKey, t } from "./i18n.js"
import { SettingsSection } from "./surfaces.js"

const path = "telegram/transport"
const modes = ["polling", "webhook"] as const

function verified(status: TelegramTransportStatus) {
  if (
    !modes.includes(status.mode) ||
    !(status.active === null || modes.includes(status.active)) ||
    typeof status.switching !== "boolean" ||
    !(status.webhookUrl === null || status.webhookUrl.startsWith("https://"))
  )
    throw new Error("Invalid Telegram transport status")
  return status
}

function changeError(error: unknown): MessageKey {
  if (error instanceof ApiError) {
    if (error.status === 400) return "telegram.unavailable"
    if (error.status === 409) return "telegram.conflict"
    if (error.status === 502) return "telegram.failed"
  }
  return "telegram.unknown"
}

export function TelegramTransport({ csrf, onExpired }: { csrf: string; onExpired(): void }) {
  const [status, setStatus] = useState<TelegramTransportStatus>()
  const [draft, setDraft] = useState<TelegramMode>()
  const [busy, setBusy] = useState<"loading" | "applying" | undefined>("loading")
  const [error, setError] = useState<MessageKey>()
  const operation = useRef<AbortController>(null)
  const refresh = useCallback(
    async (change?: { mode: TelegramMode; expectedMode: TelegramMode }) => {
      const controller = new AbortController()
      operation.current = controller
      const { signal } = controller
      setBusy(change ? "applying" : "loading")
      setError(undefined)
      try {
        let next: TelegramTransportStatus | undefined
        if (change) {
          try {
            next = verified(await request(path, csrf, change, "PUT", signal))
          } catch (failure) {
            if (signal.aborted || (failure instanceof ApiError && failure.status === 401))
              throw failure
            // A failed switch may have changed the running mode. Only repeat the read.
            setError(changeError(failure))
            setBusy("loading")
          }
        }
        const current = next ?? verified(await request(path, undefined, undefined, "GET", signal))
        if (signal.aborted) return
        setStatus(current)
        // An explicit reload updates the baseline, not an unapplied choice.
        setDraft((mode) => (change || mode === current.mode ? undefined : mode))
      } catch (failure) {
        if (signal.aborted) return
        if (failure instanceof ApiError && failure.status === 401) onExpired()
        else {
          setStatus(undefined)
          if (change) setDraft(undefined)
          setError("telegram.loadFailed")
        }
      } finally {
        if (!signal.aborted) setBusy(undefined)
      }
    },
    [csrf, onExpired],
  )
  useEffect(() => {
    void refresh()
    return () => operation.current?.abort()
  }, [refresh])

  const selected = draft ?? status?.mode
  const disabled = Boolean(busy || status?.switching)
  const canApply =
    !disabled &&
    status &&
    selected &&
    (selected !== "webhook" || status.webhookUrl !== null) &&
    (selected !== status.mode || selected !== status.active)

  return (
    <SettingsSection title={t("telegram.title")} description={t("telegram.help")}>
      <form
        aria-label={t("telegram.mode")}
        className="settings-stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (canApply) void refresh({ mode: selected, expectedMode: status.mode })
        }}
      >
        {error && (
          <Callout.Root role="alert" color="red">
            <Callout.Text>{t(error)}</Callout.Text>
          </Callout.Root>
        )}
        <div role="status" className="telegram-status">
          {busy ? (
            t(busy === "applying" ? "telegram.applying" : "record.loading")
          ) : status ? (
            <>
              <Text weight="medium">
                {t("telegram.status", {
                  saved: t(`telegram.${status.mode}`),
                  active: status.active ? t(`telegram.${status.active}`) : t("telegram.inactive"),
                })}
              </Text>
              {draft && (
                <Text as="p" weight="medium" color="orange">
                  {t("telegram.pending", { mode: t(`telegram.${draft}`) })}
                </Text>
              )}
              {status.switching && <Text as="p">{t("telegram.switching")}</Text>}
            </>
          ) : null}
        </div>
        {status && (
          <fieldset className="telegram-modes" disabled={disabled}>
            <legend>{t("telegram.mode")}</legend>
            {modes.map((mode) => (
              <label className="check" key={mode} htmlFor={`telegram-${mode}`}>
                <input
                  type="radio"
                  name="mode"
                  id={`telegram-${mode}`}
                  value={mode}
                  aria-labelledby={`telegram-${mode}-label`}
                  aria-describedby={`telegram-${mode}-help`}
                  disabled={mode === "webhook" && status.webhookUrl === null}
                  checked={selected === mode}
                  onChange={() => setDraft(mode === status.mode ? undefined : mode)}
                />
                <span>
                  <Text weight="medium" id={`telegram-${mode}-label`}>
                    {t(`telegram.${mode}`)}
                  </Text>
                  <Text as="span" color="gray" id={`telegram-${mode}-help`}>
                    {mode === "polling" ? (
                      t("telegram.pollingHelp")
                    ) : status.webhookUrl ? (
                      <>
                        {t("telegram.webhookHelp")} <code>{status.webhookUrl}</code>
                      </>
                    ) : (
                      t("telegram.unavailable")
                    )}
                  </Text>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {/* Leave room for the floating feedback button on small screens. */}
        <Flex gap="3" wrap="wrap" pl={{ initial: "7", sm: "5" }}>
          {status && (
            <Button type="submit" disabled={!canApply}>
              {t("telegram.apply")}
            </Button>
          )}
          <Button
            type="button"
            variant="soft"
            disabled={Boolean(busy)}
            onClick={() => void refresh()}
          >
            {t(status ? "telegram.reload" : "app.retry")}
          </Button>
        </Flex>
      </form>
    </SettingsSection>
  )
}
