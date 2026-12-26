import { ExclamationTriangleIcon } from "@radix-ui/react-icons"
import { Button, Callout, Heading } from "@radix-ui/themes"
import { type ReactNode, useState } from "react"
import { Trans } from "react-i18next"
import garden from "./assets/sumire-garden.svg?no-inline"
import { BrandIcon } from "./brand-icon.js"
import { t } from "./i18n.js"
import { LanguageSelector } from "./language-selector.js"
import "./session-screen.css"

export function SessionScreen({
  title = t("app.title"),
  checking,
  description,
  error,
  children,
}: {
  title?: string
  checking?: boolean
  description?: string
  error?: string
  children: ReactNode
}) {
  return (
    <main className="session-page">
      <img className="session-garden" src={garden} alt="" />
      <LanguageSelector />
      <section className="session-content" aria-busy={checking}>
        <header>
          <BrandIcon />
          <Heading as="h1" id="current-section-heading" tabIndex={-1}>
            {title}
          </Heading>
        </header>
        {description && <p>{description}</p>}
        {error && (
          <Callout.Root role="alert" color="red">
            <Callout.Icon>
              <ExclamationTriangleIcon />
            </Callout.Icon>
            <Callout.Text>{error}</Callout.Text>
          </Callout.Root>
        )}
        {children}
      </section>
    </main>
  )
}

export function PasskeyScreen({
  registering,
  recovery,
  onBack,
  busy,
  error,
  onSignIn,
}: {
  registering: boolean
  recovery: boolean
  onBack: () => void
  busy: boolean
  error: string
  onSignIn: () => void
}) {
  const [firstVisit, setFirstVisit] = useState(false)
  if (recovery || (!registering && firstVisit))
    return (
      <SessionScreen title={t(recovery ? "app.setupFailed" : "app.setupPasskey")}>
        <aside>
          {recovery && <strong role="alert">{t("app.setupRecovery")}</strong>}
          <p>
            <Trans
              i18nKey="app.firstVisitHelp"
              components={{ command: <code />, step: <span /> }}
            />
          </p>
          <p>{t("app.setupBrowser")}</p>
        </aside>
        <Button
          variant="soft"
          onClick={() => {
            setFirstVisit(false)
            onBack()
          }}
        >
          {t("app.backToSignIn")}
        </Button>
      </SessionScreen>
    )
  return (
    <SessionScreen description={registering ? t("app.registerHelp") : undefined} error={error}>
      <Button disabled={busy} onClick={onSignIn}>
        <svg
          aria-hidden="true"
          width="21"
          height="21"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="9" cy="7.5" r="3.8" />
          <path d="M2.6 20.6v-1.5c0-3 2.9-5 6.5-5 .9 0 1.7.1 2.4.3M18 13.2v7.4m0-3h2.4m-2.4 3h1.6" />
          <circle cx="18" cy="10" r="3.1" />
        </svg>
        {registering ? t("app.register") : t("app.signIn")}
      </Button>
      {!registering && (
        <aside>
          <strong>{t("app.firstVisit")}</strong>
          <Button mt="2" variant="soft" disabled={busy} onClick={() => setFirstVisit(true)}>
            {t("app.setupPasskey")}
          </Button>
        </aside>
      )}
    </SessionScreen>
  )
}
