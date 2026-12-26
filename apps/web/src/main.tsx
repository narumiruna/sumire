import type { Issue } from "@narumitw/sumire-issues"
import {
  isChatAllowed,
  isChatApproved,
  policySchema,
  validateReferences,
} from "@narumitw/sumire-policy"
import { ExclamationTriangleIcon, ReloadIcon, UpdateIcon } from "@radix-ui/react-icons"
import * as VisuallyHidden from "@radix-ui/react-visually-hidden"
import { Button, Callout, Flex, Heading, Text, Theme } from "@radix-ui/themes"
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import "@radix-ui/themes/styles.css"
import "./styles.css"
import "./chat-access.css"
import "./tool-permissions.css"
import "./admin-design.css"
import "./reading-design.css"
import "./issues.css"
import "./schedules.css"
import { AccessApproval } from "./access.js"
import { captureAccessLink, clearAccessLink, tabStorage } from "./access-link.js"
import { ImportHistory, type ImportReport } from "./activity.js"
import {
  ApiError,
  type Inventory,
  type Policy,
  type ProviderSettings,
  parseSnapshot,
  request,
  type Snapshot,
} from "./api.js"
import { AuditHistory } from "./audit.js"
import { ChatAccess } from "./chat-access.js"
import { ChatSelector, useChatDirectory } from "./chat-directory.js"
import { DurableInspector } from "./durable-inspector.js"
import { FeedbackWidget } from "./feedback.js"
import { GithubNotifications } from "./github-notifications.js"
import { errorMessage, initializeLocale, LocalizedError, t, useLocale } from "./i18n.js"
import { Issues } from "./issues.js"
import { readIssuesMcpRequest } from "./issues-mcp-oauth.js"
import { McpConnections, withoutMcpDiscovery } from "./mcp-connections.js"
import { ModelRemovalImpact } from "./model-removal-impact.js"
import {
  type EditorTarget,
  focusEditor,
  type Page,
  type PendingEditor,
  pageLabel,
  pageTitle,
  pendingEditors,
  SideNavigation,
  useNavigation,
} from "./navigation.js"
import { captureSetupLink, signInWithPasskey } from "./passkey.js"
import {
  mcpGateImpacts,
  policyChangeCount,
  policyChangeEntries,
  policyChanges,
} from "./policy-changes.js"
import { Check, Field, ModelAvailability } from "./policy-editors.js"
import { PolicyRecoveryDialog } from "./policy-recovery-dialog.js"
import { ProviderEditor } from "./provider-editor.js"
import { withModelAvailability } from "./provider-policy.js"
import { Providers } from "./providers.js"
import { RuntimeConfig } from "./runtime-config.js"
import { SaveStatus } from "./save-status.js"
import { Schedules } from "./schedules.js"
import { SectionErrorBoundary } from "./section-error-boundary.js"
import { EditorSection } from "./sections.js"
import { PasskeyScreen, SessionScreen } from "./session-screen.js"
import { Skills } from "./skills.js"
import { SlashCommands } from "./slash-commands.js"
import { PageHeader, Panel, Prose, SettingsSection } from "./surfaces.js"
import { TelegramTransport } from "./telegram-transport.js"
import { ThreeScenes } from "./three-scenes.js"
import { ToolPermissions } from "./tool-permissions.js"

initializeLocale()

const IssuesMcpConsent = lazy(() => import("./issues-mcp-consent.js"))
const initialIssuesConsent = readIssuesMcpRequest(window.location.hash)
const accessStorage = tabStorage(window)
const initialAccess =
  initialIssuesConsent === null
    ? captureAccessLink(window.location, window.history, accessStorage)
    : ""
const initialSetup =
  initialIssuesConsent === null ? captureSetupLink(window.location, window.history) : ""
const emptyInventory: Inventory = { tools: [], providers: [], mcp: [] }

function App() {
  useLocale()
  const [createdIssue, setCreatedIssue] = useState<Issue>()
  const [issuesConsent, setIssuesConsent] = useState(initialIssuesConsent)
  const isConsentView = issuesConsent !== null
  const [session, setSession] = useState<{ csrf: string; actor: string } | null | undefined>()
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [savedPolicy, setSavedPolicy] = useState<Policy>()
  const sessionVersion = useRef(0)
  const sessionGeneration = sessionVersion.current
  const [failedPolicySave, setFailedPolicySave] = useState<{
    base: Policy
    submitted: Policy
    revision: number
    message: Error | string
  }>()
  const [recoveryReview, setRecoveryReview] = useState<{
    base: Policy
    draft: Policy
    submitted: Policy
    revision: number
    failure: Error | string
    latest: Snapshot
  }>()
  const [refreshError, setRefreshError] = useState<Error | string>("")
  const [inventory, setInventory] = useState<Inventory>(emptyInventory)
  function forgetDiscovery(name: string) {
    setInventory((current) =>
      current === inventory ? withoutMcpDiscovery(current, name) : current,
    )
  }
  const runtimeGuard = useRef<(() => boolean) | undefined>(undefined)
  const [runtimePending, setRuntimePending] = useState(false)
  const [connectionRequest, setConnectionRequest] = useState(0)
  const {
    page,
    setPage: navigatePage,
    chat,
    setChat: navigateChat,
  } = useNavigation(Boolean(session && snapshot), () => runtimeGuard.current?.() ?? true)
  useEffect(() => {
    if (page !== "Secrets & variables") setConnectionRequest(0)
  }, [page])
  const [editorRequest, setEditorRequest] = useState<EditorTarget>()
  const setPage = (page: Page, anchor?: string) => {
    setEditorRequest(undefined)
    const accepted = navigatePage(page, anchor)
    if (accepted && page !== "Secrets & variables") setConnectionRequest(0)
    return accepted
  }
  const setChat = (chat: string) => {
    setEditorRequest(undefined)
    navigateChat(chat)
  }
  useEffect(() => {
    const cancel = () => setEditorRequest(undefined)
    window.addEventListener("popstate", cancel)
    return () => window.removeEventListener("popstate", cancel)
  }, [])
  const [policyReviewOpen, setPolicyReviewOpen] = useState(false)
  const openEditor = (target: EditorTarget) => {
    if (!setPage(target.page)) return
    setEditorRequest({ ...target })
  }
  useEffect(() => {
    if (!editorRequest || page !== editorRequest.page) return
    const frame = requestAnimationFrame(() => {
      focusEditor(editorRequest.selector)
      setEditorRequest(undefined)
    })
    return () => cancelAnimationFrame(frame)
  }, [editorRequest, page])
  const [error, setError] = useState<Error | string>("")
  const errorText = errorMessage(error)
  const refreshErrorText = errorMessage(refreshError)
  const [busy, setBusy] = useState(false)
  const errorAlert = useRef<HTMLDivElement>(null)
  const focusError = useRef(false)
  useEffect(() => {
    if (busy || !(error || refreshError) || !focusError.current) return
    focusError.current = false
    const alert = errorAlert.current
    // Keep modal focus inside its dialog; authentication errors are also shown there.
    if (!alert || alert.closest('[aria-hidden="true"], [inert]')) return
    alert.focus({ preventScroll: true })
    alert.scrollIntoView({ block: "center", behavior: "instant" })
  }, [busy, error, refreshError])
  const [dirty, setDirty] = useState(false)
  const [imports, setImports] = useState<ImportReport[]>([])
  const [mcpDirty, setMcpDirty] = useState(false)
  const [providerPending, setProviderPending] = useState(false)
  const [editorPending, setEditorPending] = useState<Partial<Record<PendingEditor, boolean>>>({})
  const localPending = Object.values(editorPending).some(Boolean)
  const markPending = (key: PendingEditor, value: boolean) =>
    setEditorPending((previous) => ({ ...previous, [key]: value }))
  const pending =
    dirty ||
    mcpDirty ||
    providerPending ||
    localPending ||
    runtimePending ||
    Boolean(failedPolicySave)
  const confirmDiscard = () => !pending || window.confirm(t("app.discardLeave"))
  const [editingProvider, setEditingProvider] = useState<ProviderSettings>()
  const [endpointEditorVersion, setEndpointEditorVersion] = useState(0)
  const [toolName, setToolName] = useState("")
  const [setup, setSetup] = useState<string | null>(initialSetup)
  const [accessToken, setAccessToken] = useState(initialAccess)
  const clearAccess = useCallback(() => {
    clearAccessLink(accessStorage)
    setAccessToken("")
  }, [])
  const expireSession = useCallback(() => {
    setCreatedIssue(undefined)
    sessionVersion.current++
    setFailedPolicySave(undefined)
    setRecoveryReview(undefined)
    setRefreshError("")
    setSession(null)
    setPolicyReviewOpen(false)
    setEditorRequest(undefined)
    setToolName("")
    setEditingProvider(undefined)
    setMcpDirty(false)
    setProviderPending(false)
    setEditorPending({})
    setRuntimePending(false)
    setConnectionRequest(0)
    setDirty(false)
    setSnapshot(undefined)
    setSavedPolicy(undefined)
    setBusy(false)
  }, [])
  const expireInspectorSession = useCallback(() => {
    expireSession()
    setError(new LocalizedError("app.expired"))
  }, [expireSession])
  const run = useCallback(
    async (action: () => Promise<void>, focusFailure = true) => {
      const version = sessionVersion.current
      focusError.current = false
      setBusy(true)
      setError("")
      try {
        await action()
      } catch (e) {
        if (version !== sessionVersion.current) return
        if (e instanceof ApiError && e.status === 401) expireSession()
        else focusError.current = focusFailure
        setError(e instanceof Error ? e : new LocalizedError("app.failed"))
      } finally {
        if (version === sessionVersion.current) setBusy(false)
      }
    },
    [expireSession],
  )
  const refreshResources = useCallback(async () => {
    const version = sessionGeneration
    if (version !== sessionVersion.current) return
    const [i, reports] = await Promise.all([
      request<Inventory>("inventory"),
      request<ImportReport[]>("imports"),
    ])
    if (version !== sessionVersion.current) return
    setInventory(i)
    setImports(Array.isArray(reports) ? reports : [])
  }, [sessionGeneration])
  const load = useCallback(async () => {
    const version = sessionGeneration
    if (version !== sessionVersion.current) return
    const [s, i, reports] = await Promise.all([
      request<Snapshot>("settings"),
      request<Inventory>("inventory"),
      request<ImportReport[]>("imports"),
    ])
    if (version !== sessionVersion.current) return
    setRefreshError("")
    setFailedPolicySave(undefined)
    setRecoveryReview(undefined)
    const parsed = parseSnapshot(s)
    setSnapshot(parsed)
    setSavedPolicy(parsed.policy)
    setInventory(i)
    setImports(Array.isArray(reports) ? reports : [])
    setDirty(false)
  }, [sessionGeneration])
  const directory = useChatDirectory(
    Boolean(session) && !isConsentView && (page === "Durable" || page === "Schedule"),
    chat,
    expireInspectorSession,
  )
  const { knownChats } = directory
  const confirmConsentEntry = useEffectEvent(() => {
    // Policy and exact-tool input live in App and do not unmount with the workspace.
    const drafts = (Object.keys(editorPending) as PendingEditor[]).filter(
      (key) => key !== "tool" && editorPending[key],
    )
    const otherDrafts = mcpDirty || providerPending || drafts.some((key) => key !== "endpoint")
    if (otherDrafts || editorPending.endpoint) {
      if (!window.confirm(t(otherDrafts ? "app.discardConsentEditors" : "app.discardEndpoint")))
        return false
    }
    if (runtimeGuard.current && !runtimeGuard.current()) return false
    if (drafts.length) {
      setEditorPending((previous) => {
        const next = { ...previous }
        for (const key of drafts) delete next[key]
        return next
      })
    }
    if (editorPending.endpoint) setEditingProvider(undefined)
    if (mcpDirty) setMcpDirty(false)
    if (providerPending) setProviderPending(false)
    return true
  })
  useEffect(() => {
    const capture = (event: HashChangeEvent) => {
      const consent = readIssuesMcpRequest(window.location.hash)
      if (consent !== null && readIssuesMcpRequest(new URL(event.oldURL).hash) === null) {
        if (!confirmConsentEntry()) {
          window.history.replaceState(window.history.state, "", event.oldURL)
          return
        }
      }
      setIssuesConsent(consent)
      if (consent !== null) return
      const params = new URLSearchParams(window.location.hash.slice(1))
      if (params.has("allow")) {
        setAccessToken(captureAccessLink(window.location, window.history, accessStorage))
        setSetup("")
      } else if (params.has("setup")) {
        setSetup(captureSetupLink(window.location, window.history))
      }
    }
    window.addEventListener("hashchange", capture)
    return () => window.removeEventListener("hashchange", capture)
  }, [])
  useEffect(() => {
    void request<{ csrf: string; actor: string }>("session").then(setSession, (e) => {
      setSession(null)
      if (!(e instanceof ApiError && e.status === 401))
        setError(new LocalizedError("app.loadFailed"))
    })
  }, [])
  const resumeWorkspace = useEffectEvent(() => {
    // Consent can interrupt a draft in the same session. Expiry clears the draft and snapshot.
    if (snapshot && dirty) return
    void run(load, false)
  })
  useEffect(() => {
    if (session && !isConsentView) resumeWorkspace()
  }, [session, isConsentView])
  useEffect(() => {
    if (!pending) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [pending])
  const update = (policy: Policy) => {
    if (snapshot) {
      setSnapshot({ ...snapshot, policy })
      setDirty(policyChanges(savedPolicy ?? policy, policy).length > 0)
    }
  }
  const signIn = (setup: string) =>
    void run(async () => {
      try {
        const next = await signInWithPasskey(setup)
        setSetup("")
        setSession(next)
      } catch (failure) {
        // Registration denies expired, superseded and otherwise invalid links alike.
        if (!setup || !(failure instanceof ApiError) || failure.status !== 403) throw failure
        setSetup((current) => (current === setup ? null : current))
      }
    })
  if (issuesConsent !== null)
    return (
      <Suspense
        fallback={
          <SessionScreen title={t("issuesMcp.consentTitle")} checking>
            <Text role="status">{t("issuesMcp.checkingRequest")}</Text>
          </SessionScreen>
        }
      >
        <IssuesMcpConsent
          key={`${issuesConsent}:${sessionGeneration}:${Boolean(session)}`}
          requestId={issuesConsent}
          csrf={session?.csrf}
          checkingSession={session === undefined}
          signingIn={busy}
          signInError={errorText}
          onSignIn={() => signIn("")}
          onExpired={expireInspectorSession}
        />
      </Suspense>
    )
  if (session === undefined)
    return (
      <SessionScreen checking description={t("app.loadingSession")}>
        <Text size="2" color="gray" role="status">
          {t("app.checkingSession")}
        </Text>
      </SessionScreen>
    )
  if (!session)
    return (
      <PasskeyScreen
        registering={Boolean(setup)}
        recovery={setup === null}
        onBack={() => setSetup("")}
        busy={busy}
        error={errorText}
        onSignIn={() => signIn(setup ?? "")}
      />
    )
  if (!snapshot)
    return (
      <SessionScreen description={t("app.loadHelp")} error={errorText}>
        {!error && <Text role="status">{t("app.loadingSettings")}</Text>}
        <Button variant="soft" onClick={() => void run(load)}>
          <ReloadIcon aria-hidden />
          {t("app.retry")}
        </Button>
      </SessionScreen>
    )
  const policy = snapshot.policy
  return (
    <div className={`admin-shell reading-first${page === "Durable" ? " admin-shell-durable" : ""}`}>
      <SideNavigation
        page={page}
        chat={chat}
        actor={session.actor}
        onNavigate={setPage}
        account={{
          disabled: busy,
          onSignOut: () =>
            void run(async () => {
              if (!confirmDiscard()) return
              clearAccess()
              await request("logout", session.csrf)
              expireSession()
            }),
        }}
      />
      <main aria-busy={busy}>
        <PageHeader
          title={pageTitle(page)}
          actions={
            page !== "Durable" &&
            page !== "Issues" &&
            page !== "3D scenes" &&
            page !== "Telegram" &&
            page !== "Schedule" && (
              <Button
                variant="ghost"
                aria-label={t("app.refresh")}
                disabled={
                  busy || dirty || localPending || runtimePending || Boolean(failedPolicySave)
                }
                onClick={() => void run(load)}
              >
                <UpdateIcon aria-hidden />
                <span className="workspace-action-label">{t("app.refresh")}</span>
              </Button>
            )
          }
        />
        {(error || refreshError) && (
          <Callout.Root
            ref={errorAlert}
            tabIndex={-1}
            color="red"
            role="alert"
            className="workspace-error"
          >
            <Callout.Icon>
              <ExclamationTriangleIcon />
            </Callout.Icon>
            <Callout.Text>
              {errorText || refreshErrorText}{" "}
              {error && (failedPolicySave ? t("app.retainedDraft") : t("app.retryHelp"))}
            </Callout.Text>
          </Callout.Root>
        )}
        {accessToken && (
          <AccessApproval
            key={accessToken}
            token={accessToken}
            clear={clearAccess}
            csrf={session.csrf}
            snapshot={snapshot}
            disabled={busy || pending}
            run={run}
            refresh={load}
          />
        )}
        {!(
          (page === "Durable" || page === "Telegram") &&
          !pending &&
          !busy &&
          snapshot.status === "applied" &&
          snapshot.revision === snapshot.applied
        ) && (
          <SaveStatus
            quiet
            snapshot={snapshot}
            reviewOpen={policyReviewOpen}
            onReviewOpenChange={setPolicyReviewOpen}
            entries={policyChangeEntries(savedPolicy ?? policy, policy)}
            changeCount={policyChangeCount(savedPolicy ?? policy, policy)}
            mcpImpacts={
              policyReviewOpen && savedPolicy
                ? mcpGateImpacts(savedPolicy, policy, inventory.mcp, snapshot)
                : undefined
            }
            removalReview={<ModelRemovalImpact before={savedPolicy ?? policy} after={policy} />}
            runtimePending={runtimePending}
            modelReview={
              savedPolicy &&
              (savedPolicy.model !== policy.model ||
                policy.models.some((ref) => !savedPolicy.models.includes(ref)))
                ? {
                    before: savedPolicy.model,
                    after: policy.model,
                    added: policy.models.filter((ref) => !savedPolicy.models.includes(ref)),
                  }
                : undefined
            }
            unfinished={(Object.keys(pendingEditors) as PendingEditor[])
              .filter((key) => editorPending[key])
              .map((key) => pendingEditors[key])}
            openEditor={openEditor}
            dirty={dirty}
            busy={busy}
            localPending={localPending}
            mcpDirty={mcpDirty}
            providerPending={providerPending}
            navigate={setPage}
            recover={
              failedPolicySave
                ? () =>
                    void run(async () => {
                      const version = sessionVersion.current
                      const latest = await request<Snapshot>("settings")
                      if (version !== sessionVersion.current) return
                      setRecoveryReview({
                        base: failedPolicySave.base,
                        draft: policy,
                        submitted: failedPolicySave.submitted,
                        revision: failedPolicySave.revision,
                        failure: failedPolicySave.message,
                        latest: parseSnapshot(latest),
                      })
                    })
                : undefined
            }
            apply={() =>
              void run(async () => {
                if (failedPolicySave) throw new LocalizedError("app.reviewBeforeSave")
                const submitted = policySchema.parse(policy)
                validateReferences(submitted)
                const version = sessionVersion.current
                let committed: Snapshot
                try {
                  committed = await request<Snapshot>(
                    "settings",
                    session.csrf,
                    { revision: snapshot.revision, policy: submitted },
                    "PUT",
                  )
                  committed = parseSnapshot(committed)
                  if (committed.revision <= snapshot.revision)
                    throw new LocalizedError("app.unknownSaveHelp")
                } catch (failure) {
                  if (version !== sessionVersion.current) return
                  if (!(failure instanceof ApiError && failure.status === 401))
                    setFailedPolicySave((previous) => ({
                      base: previous?.base ?? savedPolicy ?? policy,
                      submitted: previous?.submitted ?? submitted,
                      revision: previous?.revision ?? snapshot.revision,
                      message:
                        failure instanceof Error ? failure : new LocalizedError("app.unknownSave"),
                    }))
                  throw failure
                }
                if (version !== sessionVersion.current) return
                setSnapshot(committed)
                setSavedPolicy(committed.policy)
                setDirty(false)
                setFailedPolicySave(undefined)
                setRefreshError("")
                try {
                  await refreshResources()
                } catch (failure) {
                  if (version !== sessionVersion.current) return
                  if (failure instanceof ApiError && failure.status === 401) throw failure
                  focusError.current = true
                  setRefreshError(new LocalizedError("app.refreshFailed"))
                }
              })
            }
            retry={() =>
              void run(async () => {
                await request("apply", session.csrf)
                await load()
              })
            }
            discard={() => {
              if (
                window.confirm(failedPolicySave ? t("app.discardUnknown") : t("app.discardPolicy"))
              ) {
                setSnapshot({ ...snapshot, policy: savedPolicy ?? policy })
                setDirty(false)
              }
            }}
          />
        )}
        {recoveryReview && (
          <PolicyRecoveryDialog
            {...recoveryReview}
            failure={errorMessage(recoveryReview.failure)}
            onReturnFocus={() => {
              if (document.querySelector('[role="alertdialog"]')) return
              const target =
                document.getElementById("policy-recovery-trigger") ??
                document.getElementById("save-status")
              if (target?.checkVisibility()) target.focus()
            }}
            onCancel={() => {
              setRecoveryReview(undefined)
              setError(recoveryReview.failure)
            }}
            onConfirm={(recovered) => {
              const latest = recoveryReview.latest
              const hasChanges = policyChanges(latest.policy, recovered).length > 0
              setSavedPolicy(latest.policy)
              setSnapshot({ ...latest, policy: recovered })
              setDirty(hasChanges)
              setFailedPolicySave(undefined)
              setRecoveryReview(undefined)
              setError(latest.revision === recoveryReview.revision ? recoveryReview.failure : "")
              if (hasChanges) setPolicyReviewOpen(true)
            }}
          />
        )}
        {page === "Issues" && (
          <Issues
            key={session.csrf}
            csrf={session.csrf}
            created={createdIssue}
            onConsumed={() => setCreatedIssue(undefined)}
            onExpired={expireSession}
          />
        )}
        {page === "3D scenes" && (
          <SectionErrorBoundary label={pageTitle(page)}>
            <ThreeScenes
              key={session.csrf}
              csrf={session.csrf}
              onExpired={expireInspectorSession}
            />
          </SectionErrorBoundary>
        )}
        <fieldset disabled={busy} className="editor-panel" aria-label={t("app.editors")}>
          <EditorSection active={page === "Schedule"} aria-label={t("nav.schedule")}>
            <Schedules
              key={session.csrf}
              active={page === "Schedule"}
              csrf={session.csrf}
              allowedIds={
                savedPolicy
                  ? [...savedPolicy.privateUsers, ...savedPolicy.groups].filter((id) =>
                      isChatAllowed(savedPolicy, id),
                    )
                  : []
              }
              knownChats={knownChats}
              selectedChat={chat}
              ready={snapshot.status === "applied" && snapshot.applied === snapshot.revision}
              onExpired={expireSession}
              onPending={(value) => markPending("schedule", value)}
            />
          </EditorSection>
          <EditorSection active={page === "Chats"} aria-label={t("nav.chats")}>
            <ChatAccess
              policy={policy}
              saved={savedPolicy ?? policy}
              target={chat}
              active={page === "Chats"}
              revision={snapshot.revision}
              onChange={update}
              onPending={(value) => markPending("access", value)}
              onReview={() => setPolicyReviewOpen(true)}
              onExpired={expireInspectorSession}
            />
          </EditorSection>
          {page === "Durable" && (
            <SectionErrorBoundary key={chat} label={t("app.inspector")}>
              <DurableInspector
                key={chat}
                chat={chat}
                chatSelector={
                  <ChatSelector title={null} directory={directory} chat={chat} onSelect={setChat} />
                }
                metadata={directory.selected.chat}
                metadataLoading={directory.selected.loading}
                metadataError={directory.selected.error}
                onMetadataRetry={directory.refresh}
                onChats={() =>
                  setPage(
                    "Chats",
                    isChatApproved(policy, Number(chat))
                      ? "chat-access-management"
                      : "access-id-input",
                  )
                }
                onSessionExpired={expireInspectorSession}
              />
            </SectionErrorBoundary>
          )}
          <EditorSection active={page === "Skills"} aria-label={t("app.skills")}>
            <Skills
              policy={policy}
              saved={savedPolicy ?? policy}
              inventory={inventory}
              onChange={update}
            />
          </EditorSection>
          <EditorSection
            active={page === "Tool permissions"}
            aria-label={t("app.tools")}
            className="admin-page--permissions"
          >
            <ToolPermissions
              key={session.actor}
              actor={session.actor}
              dirty={dirty}
              policy={policy}
              saved={savedPolicy ?? policy}
              inventory={inventory}
              onChange={update}
            />
            <div className="permission-footer">
              <details className="permission-manual">
                <summary>{t("app.exactTool")}</summary>
                <Panel as="fieldset">
                  <legend>{t("app.manualTool")}</legend>
                  <Field
                    id="tool-input"
                    label={t("app.additionalTool")}
                    value={toolName}
                    onChange={(v) => {
                      setToolName(v)
                      markPending("tool", Boolean(v))
                    }}
                  />
                  <Button
                    disabled={!toolName}
                    onClick={() => {
                      update({ ...policy, tools: [...new Set([...policy.tools, toolName])] })
                      setToolName("")
                      markPending("tool", false)
                    }}
                  >
                    {t("app.addTool")}
                  </Button>
                  {toolName && (
                    <Button
                      variant="soft"
                      onClick={() => {
                        setToolName("")
                        markPending("tool", false)
                      }}
                    >
                      {t("app.clearTool")}
                    </Button>
                  )}
                  <Prose size="2">{t("app.exactToolHelp")}</Prose>
                </Panel>
              </details>
              <Button variant="soft" onClick={() => setPage("MCP connections")}>
                {t("app.manageMcp")}
              </Button>
            </div>
          </EditorSection>
          <EditorSection
            active={page === "MCP connections"}
            aria-label={pageLabel("MCP connections")}
            className="admin-page--mcp"
          >
            <McpConnections
              inventory={inventory}
              policy={policy}
              saved={savedPolicy ?? policy}
              snapshot={snapshot}
              csrf={session.csrf}
              busy={busy}
              dirty={dirty || Boolean(failedPolicySave)}
              localPending={localPending}
              mcpDirty={mcpDirty}
              secretPending={Boolean(editorPending.secret)}
              setMcpDirty={setMcpDirty}
              markPending={markPending}
              onTools={() => setPage("Tool permissions")}
              onDiscoveryLost={forgetDiscovery}
              run={run}
              load={load}
            />
          </EditorSection>
          <EditorSection
            active={page === "Model Providers"}
            aria-label={t("app.providers")}
            className="admin-page--providers"
          >
            <Providers
              snapshot={snapshot}
              inventory={inventory}
              csrf={session.csrf}
              dirty={dirty || mcpDirty || localPending || Boolean(failedPolicySave)}
              busy={busy}
              run={run}
              refresh={load}
              error={errorText}
              onPending={setProviderPending}
              onChange={update}
              editorTarget={
                editorRequest?.page === "Model Providers" ? editorRequest.selector : undefined
              }
              savedPolicy={savedPolicy ?? policy}
              onSelectProvider={() => {
                if (!editorPending.endpoint) return true
                if (!window.confirm(t("app.discardEndpoint"))) return false
                setEditingProvider(undefined)
                setEndpointEditorVersion((version) => version + 1)
                markPending("endpoint", false)
                return true
              }}
              onCustomEndpoint={() => {
                if (editorPending.endpoint && !window.confirm(t("app.discardEndpoint")))
                  return false
                setEditingProvider(undefined)
                setEndpointEditorVersion((version) => version + 1)
                markPending("endpoint", false)
                setEditorRequest({ page: "Model Providers", selector: "#endpoint-provider-id" })
                return true
              }}
              connection={(providerId) => (
                <details className="provider-advanced">
                  <summary>{t("app.endpoint")}</summary>
                  <Prose size="2">{t("app.endpointHelp")}</Prose>
                  {policy.providers
                    .filter((p) => !providerId || p.id === providerId)
                    .map((p) => (
                      <Panel key={p.id}>
                        <Check
                          label={t("app.providerEnabled", { provider: p.id })}
                          checked={p.enabled}
                          onChange={(v) =>
                            update({
                              ...policy,
                              providers: policy.providers.map((row) =>
                                row.id === p.id ? { ...row, enabled: v } : row,
                              ),
                            })
                          }
                        />
                        <Flex gap="2" wrap="wrap">
                          <Button
                            variant="soft"
                            onClick={() => {
                              if (
                                !editorPending.endpoint ||
                                window.confirm(t("app.discardEndpoint"))
                              ) {
                                setEditingProvider(p)
                                markPending("endpoint", false)
                              }
                            }}
                          >
                            {t("app.editConfig", { provider: p.id })}
                          </Button>
                          <Button
                            variant="soft"
                            color="red"
                            onClick={() =>
                              update({
                                ...policy,
                                providers: policy.providers.filter((row) => row.id !== p.id),
                              })
                            }
                          >
                            {t("app.removeConfig")}
                          </Button>
                        </Flex>
                      </Panel>
                    ))}
                  <ProviderEditor
                    key={`${JSON.stringify(editingProvider) ?? "new"}:${endpointEditorVersion}`}
                    initial={editingProvider}
                    onDiscard={() => {
                      setEndpointEditorVersion((version) => version + 1)
                      markPending("endpoint", false)
                    }}
                    onPending={(v) => markPending("endpoint", v)}
                    onAdd={(p) => {
                      update({
                        ...policy,
                        providers: [...policy.providers.filter((row) => row.id !== p.id), p],
                      })
                      setEditingProvider(undefined)
                      markPending("endpoint", false)
                    }}
                  />
                </details>
              )}
              availability={
                <SettingsSection
                  title={t("app.availability")}
                  id="model-availability"
                  tabIndex={-1}
                >
                  <ModelAvailability
                    saved={(savedPolicy ?? policy).models}
                    value={policy.models}
                    onChange={(models) => update(withModelAvailability(policy, models))}
                  />
                  <ModelRemovalImpact before={savedPolicy ?? policy} after={policy} />
                </SettingsSection>
              }
            />
          </EditorSection>
          <EditorSection active={page === "GitHub mentions"} aria-label={t("app.github")}>
            <GithubNotifications
              active={page === "GitHub mentions"}
              policy={policy}
              saved={savedPolicy ?? policy}
              disabled={busy || runtimePending}
              onChange={update}
              onPending={(value) => markPending("githubMentionAuthor", value)}
              onNavigate={setPage}
              onOpenConnection={() => {
                if (setPage("Secrets & variables")) setConnectionRequest((request) => request + 1)
              }}
              application={snapshot}
              onSessionExpired={expireInspectorSession}
            />
          </EditorSection>
          {page === "Telegram" && (
            <EditorSection active aria-label={t("nav.telegram")}>
              <TelegramTransport
                key={session.csrf}
                csrf={session.csrf}
                onExpired={expireInspectorSession}
              />
            </EditorSection>
          )}
          {page === "Slash commands" && (
            <EditorSection active aria-label={t("nav.slashCommands")}>
              <SlashCommands
                policy={policy}
                inventory={inventory}
                onChange={(slashCommands) => update({ ...policy, slashCommands })}
              />
            </EditorSection>
          )}
          {page === "Secrets & variables" && (
            <EditorSection active aria-label={t("app.secrets")}>
              <RuntimeConfig
                key={sessionGeneration}
                connectionRequest={connectionRequest}
                csrf={session.csrf}
                revision={snapshot.revision}
                application={snapshot}
                blocked={
                  busy ||
                  dirty ||
                  mcpDirty ||
                  providerPending ||
                  localPending ||
                  Boolean(failedPolicySave)
                }
                onPending={setRuntimePending}
                guard={runtimeGuard}
                onSessionExpired={expireInspectorSession}
                onCommitted={(value) =>
                  setSnapshot((current) =>
                    current
                      ? {
                          ...current,
                          revision: value.revision,
                          applied: value.applied,
                          status: value.status,
                        }
                      : current,
                  )
                }
                refresh={load}
              />
            </EditorSection>
          )}
          <EditorSection
            active={page === "Audit"}
            aria-label={t("app.audit")}
            className="admin-page--audit"
          >
            <div className="audit-workspace">
              <section className="audit-configuration" aria-label={t("app.configOperations")}>
                <Heading size="3">{t("app.configActivity")}</Heading>
                <Prose size="2">{t("app.activityHelp")}</Prose>
                <AuditHistory revision={snapshot.revision} run={run} />
              </section>
              <section className="audit-imports" aria-label={t("app.importReports")}>
                <Heading size="3">{t("app.importReports")}</Heading>
                <ImportHistory reports={imports} />
              </section>
            </div>
          </EditorSection>
        </fieldset>

        <VisuallyHidden.Root>
          <span role="status">
            {busy
              ? t("app.operation")
              : error
                ? t("app.operationError")
                : pending
                  ? t("app.pending")
                  : t("app.noPending")}
          </span>
        </VisuallyHidden.Root>
      </main>
      {createdIssue && page !== "Issues" && (
        <div className="feedback-saved-notice" data-feedback-ui role="status">
          {t("issues.saved", { id: createdIssue.id })}
          <Button variant="ghost" onClick={() => setPage("Issues")}>
            {t("issues.view")}
          </Button>
        </div>
      )}
      <FeedbackWidget
        key={session.csrf}
        csrf={session.csrf}
        section={page}
        onExpired={expireSession}
        onCreated={(issue) => {
          setCreatedIssue(issue)
          setPage("Issues")
        }}
      />
    </div>
  )
}
const root = document.getElementById("root")
if (root)
  createRoot(root).render(
    <Theme appearance="light" accentColor="teal" grayColor="sand" radius="small">
      <App />
    </Theme>,
  )
