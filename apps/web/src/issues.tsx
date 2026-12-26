import type { Issue, IssuePage, IssueState } from "@narumitw/sumire-issues"
import { Badge, Button, Callout, Flex, Heading, Text } from "@radix-ui/themes"
import { lazy, Suspense, useEffect, useRef, useState } from "react"
import { ApiError, request } from "./api.js"
import { errorMessage, getLocale, LocalizedError, type MessageKey, t } from "./i18n.js"
import { IssueAnalysisPanel } from "./issue-analysis.js"
import { IssuesList } from "./issues-list.js"

const IssuesMcpGrants = lazy(() => import("./issues-mcp-grants.js"))
const date = (value: number) => new Date(value).toLocaleString(getLocale())
export function Issues({
  csrf,
  created,
  onExpired,
  onConsumed,
}: {
  csrf: string
  created?: Issue
  onExpired(): void
  onConsumed(): void
}) {
  const [page, setPage] = useState<IssuePage>()
  const [selected, setSelected] = useState<Issue | undefined>(created)
  const [filter, setFilter] = useState<IssueState | "">("")
  const [cursors, setCursors] = useState<number[]>([])
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error>()
  const [listError, setListError] = useState<Error>()
  const listRef = useRef<HTMLDivElement>(null)
  const returnToIssue = useRef<number | undefined>(undefined)
  const [screenshotReload, setScreenshotReload] = useState(0)
  const generation = useRef(0)
  const alive = useRef(true)
  const requests = useRef(new AbortController())
  const [notice, setNotice] = useState<number>()
  const onConsumedRef = useRef(onConsumed)
  onConsumedRef.current = onConsumed
  const onExpiredRef = useRef(onExpired)
  onExpiredRef.current = onExpired
  useEffect(
    () => () => {
      alive.current = false
      generation.current++
      requests.current.abort()
    },
    [],
  )
  useEffect(() => {
    if (created) {
      generation.current++
      returnToIssue.current = undefined
      setError(undefined)
      setNotice(created.id)
      onConsumedRef.current()
      setSelected(created)
      setCursors([])
      setFilter("")
      setRefresh((value) => value + 1)
    }
  }, [created])
  // biome-ignore lint/correctness/useExhaustiveDependencies: Explicit refresh invalidates the bounded issue page.
  useEffect(() => {
    const controller = new AbortController()
    setPage(undefined)
    setListError(undefined)
    const query = new URLSearchParams()
    if (filter) query.set("state", filter)
    const before = cursors.at(-1)
    if (before) query.set("before", String(before))
    void request<IssuePage>(`issues?${query}`, undefined, undefined, "GET", controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setPage(value)
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) onExpiredRef.current()
        else
          setListError(
            error instanceof ApiError ? error : new LocalizedError("issues.list.readFailed"),
          )
      })
    return () => controller.abort()
  }, [filter, cursors, refresh])
  useEffect(() => {
    const issueId = returnToIssue.current
    const list = listRef.current
    if (issueId === undefined || !list || selected || busy || (!page && !listError)) return
    returnToIssue.current = undefined
    // Do not take focus back if the administrator moved on while the list loaded.
    if (list.ownerDocument.activeElement !== list.ownerDocument.body) return
    const row = list.querySelector<HTMLButtonElement>(`button[data-issue-id="${issueId}"]`)
    const fallback = list.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
    const target = row ?? fallback
    target?.focus()
  }, [busy, listError, page, selected])
  async function operate(
    work: (version: number) => Promise<void>,
    fallback: MessageKey = "issues.detail.failed",
  ) {
    if (busy) return
    setBusy(true)
    setError(undefined)
    const version = ++generation.current
    try {
      await work(version)
    } catch (error) {
      if (!alive.current) return
      if (error instanceof ApiError && error.status === 401) onExpiredRef.current()
      else if (version === generation.current)
        setError(error instanceof ApiError ? error : new LocalizedError(fallback))
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  async function detail(id: number, version: number) {
    const issue = await request<Issue>(
      `issues/${id}`,
      undefined,
      undefined,
      "GET",
      requests.current.signal,
    )
    if (alive.current && version === generation.current) {
      setSelected(issue)
      setScreenshotReload((value) => value + 1)
    }
  }
  const visibleError = error || (!selected && listError)
  return (
    <section aria-label={t("nav.issues")} className="issues-workspace">
      {notice && (
        <Text as="p" role="status">
          {t("issues.saved", { id: notice })}
        </Text>
      )}
      {visibleError && (
        <Callout.Root color="red" role="alert">
          <Callout.Text>{errorMessage(visibleError)}</Callout.Text>
        </Callout.Root>
      )}
      {selected ? (
        <article className="issue-detail" aria-labelledby="issue-detail-heading">
          <header className="issue-detail-header">
            <Heading as="h2" id="issue-detail-heading" size="6">
              #{selected.id} {selected.title}
            </Heading>
            <Badge color={selected.state === "open" ? "green" : "gray"}>
              {t(`issues.list.${selected.state}`)}
            </Badge>
          </header>
          <Flex className="issue-detail-actions" gap="3" wrap="wrap" align="center">
            <Button
              variant="soft"
              disabled={busy}
              onClick={() => {
                generation.current++
                returnToIssue.current = selected.id
                setSelected(undefined)
              }}
            >
              {t("issues.detail.back")}
            </Button>
            <Button
              variant="soft"
              disabled={busy}
              onClick={() => void operate((version) => detail(selected.id, version))}
            >
              {t("issues.detail.refresh")}
            </Button>
            <Button
              variant="soft"
              disabled={busy}
              onClick={() =>
                void operate(async (version) => {
                  const issue = await request<Issue>(
                    `issues/${selected.id}`,
                    csrf,
                    {
                      revision: selected.revision,
                      state: selected.state === "open" ? "closed" : "open",
                    },
                    "PUT",
                    requests.current.signal,
                  )
                  if (alive.current) {
                    if (version === generation.current) setSelected(issue)
                    setRefresh((value) => value + 1)
                  }
                })
              }
            >
              {t(selected.state === "open" ? "issues.detail.close" : "issues.detail.reopen")}
            </Button>
            <Button
              color="red"
              variant="soft"
              disabled={busy}
              onClick={() => {
                if (!window.confirm(t("issues.detail.confirmDelete", { id: selected.id }))) return
                void operate(async (version) => {
                  await request(
                    `issues/${selected.id}`,
                    csrf,
                    { revision: selected.revision },
                    "DELETE",
                    requests.current.signal,
                  )
                  if (alive.current) {
                    if (version === generation.current) {
                      generation.current++
                      setSelected(undefined)
                    }
                    setCursors([])
                    setRefresh((value) => value + 1)
                  }
                })
              }}
            >
              {t("issues.detail.delete")}
            </Button>
          </Flex>
          <div className="issue-detail-columns">
            <div className="issue-report">
              <div className="issue-report-meta">
                <Text as="p" size="2" color="gray">
                  {selected.section} · {date(selected.createdAt)}
                </Text>
                <Text as="p" size="2" color="gray">
                  {t("issues.detail.viewport", selected.source.viewport)}
                  {" · "}
                  {t("issues.detail.updated", { time: date(selected.updatedAt) })}
                </Text>
              </div>
              {selected.description ? (
                <p className="issue-description">{selected.description}</p>
              ) : (
                <Text as="p" color="gray">
                  {t("issues.detail.noDescription")}
                </Text>
              )}
              {selected.hasScreenshot && (
                <IssueScreenshot
                  key={`image:${selected.id}`}
                  id={selected.id}
                  reload={screenshotReload}
                />
              )}
            </div>
            <IssueAnalysisPanel
              key={selected.id}
              issue={selected}
              csrf={csrf}
              onExpired={onExpired}
            />
          </div>
        </article>
      ) : (
        <IssuesList
          page={page}
          filter={filter}
          failed={Boolean(listError)}
          busy={busy}
          hasPrevious={cursors.length > 0}
          grants={
            <Suspense fallback={null}>
              <IssuesMcpGrants csrf={csrf} onExpired={onExpired} />
            </Suspense>
          }
          listRef={listRef}
          onFilter={(value) => {
            setFilter(value)
            setCursors([])
          }}
          onRefresh={() => setRefresh((value) => value + 1)}
          onPrevious={() => setCursors((value) => value.slice(0, -1))}
          onNext={(next) => setCursors((value) => [...value, next])}
          onOpen={(id) => void operate((version) => detail(id, version), "issues.list.openFailed")}
        />
      )}
    </section>
  )
}

function IssueScreenshot({ id, reload }: { id: number; reload: number }) {
  const [failed, setFailed] = useState(false)
  return (
    <>
      {failed && (
        <Callout.Root color="red" role="alert">
          <Callout.Text>{t("issues.detail.screenshotFailed")}</Callout.Text>
        </Callout.Root>
      )}
      <img
        key={reload}
        className="issue-screenshot"
        src={`/api/issues/${id}/screenshot?reload=${reload}`}
        alt={t("issues.detail.screenshot", { id })}
        hidden={failed}
        onError={(event) => {
          if (event.currentTarget.isConnected) setFailed(true)
        }}
        onLoad={(event) => {
          const image = event.currentTarget
          void image.decode().then(
            () => {
              if (image.isConnected) setFailed(false)
            },
            () => {
              if (image.isConnected) setFailed(true)
            },
          )
        }}
      />
    </>
  )
}
