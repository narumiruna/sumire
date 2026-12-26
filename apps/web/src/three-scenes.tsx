import {
  type ThreeSceneAdminRow,
  type ThreeSceneList,
  type ThreeSceneStatus,
  type ThreeSceneVisibilityInput,
  threeSceneAdminRowSchema,
  threeSceneListQuerySchema,
  threeSceneListSchema,
} from "@narumitw/sumire-contracts/three-scenes"
import { ReloadIcon } from "@radix-ui/react-icons"
import { AlertDialog, Button, Flex, Heading, Text, TextField } from "@radix-ui/themes"
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { ApiError, request } from "./api.js"
import { type MessageKey, t } from "./i18n.js"
import { sceneStatusLabels, ThreeScenesTable } from "./three-scenes-table.js"
import "./three-scenes.css"

type Filter = ThreeSceneStatus | ""
type Query = { q: string; status: Filter; cursors: string[] }
type Result = { state: "loading" | "failed" } | { state: "ready"; page: ThreeSceneList }
type Feedback = { key: MessageKey; error?: boolean; title?: string }

const initialQuery: Query = { q: "", status: "", cursors: [] }
const filters = ["", "published", "unpublished"] as const

async function readPage({ q, status, cursors }: Query, signal: AbortSignal) {
  const params = new URLSearchParams()
  if (q) params.set("q", q)
  if (status) params.set("status", status)
  const cursor = cursors.at(-1)
  if (cursor !== undefined) params.set("cursor", cursor)
  const path = params.size ? `three-scenes?${params}` : "three-scenes"
  return threeSceneListSchema.parse(await request(path, undefined, undefined, "GET", signal))
}

export function ThreeScenes({ csrf, onExpired }: { csrf: string; onExpired(): void }) {
  const id = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const [search, setSearch] = useState("")
  const [query, setQuery] = useState(initialQuery)
  const [result, setResult] = useState<Result>({ state: "loading" })
  const [feedback, setFeedback] = useState<Feedback>()
  const [confirming, setConfirming] = useState<ThreeSceneAdminRow>()
  const [saving, setSaving] = useState(false)
  const operation = useRef<AbortController>(null)
  const returnToRow = useRef<string>(undefined)
  const page = result.state === "ready" ? result.page : undefined
  const next = page?.next
  const previous = query.cursors.length > 0
  const visibilityId = (sceneId: string) => `${id}-${sceneId}-visibility`

  const load = useCallback(
    async (nextQuery: Query) => {
      operation.current?.abort()
      const controller = new AbortController()
      operation.current = controller
      setQuery(nextQuery)
      setResult({ state: "loading" })
      setFeedback(undefined)
      try {
        const page = await readPage(nextQuery, controller.signal)
        if (!controller.signal.aborted) setResult({ state: "ready", page })
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) onExpired()
        else setResult({ state: "failed" })
      }
    },
    [onExpired],
  )
  useEffect(() => {
    void load(initialQuery)
    return () => operation.current?.abort()
  }, [load])

  // biome-ignore lint/correctness/useExhaustiveDependencies: Restore focus only after the new result is in the DOM.
  useLayoutEffect(() => {
    const buttonId = returnToRow.current
    returnToRow.current = undefined
    if (buttonId && document.activeElement === document.body)
      (document.getElementById(buttonId) ?? heading.current)?.focus()
  }, [result])

  async function copyLink(scene: ThreeSceneAdminRow) {
    const current = operation.current
    setFeedback(undefined)
    let feedback: Feedback
    try {
      await navigator.clipboard.writeText(scene.url)
      feedback = { key: "threeScenes.copied", title: scene.title }
    } catch {
      feedback = { key: "threeScenes.copyFailed", error: true }
    }
    if (operation.current === current && !current?.signal.aborted) setFeedback(feedback)
  }

  async function changeVisibility(scene: ThreeSceneAdminRow) {
    if (saving) return
    const controller = new AbortController()
    operation.current = controller
    setSaving(true)
    setFeedback(undefined)
    const { signal } = controller
    const input: ThreeSceneVisibilityInput = {
      status: scene.status === "published" ? "unpublished" : "published",
      expectedVisibilityRevision: scene.visibilityRevision,
    }
    const keepRowFocus = () => {
      const button = document.getElementById(visibilityId(scene.id))
      if (button?.closest("tr")?.contains(document.activeElement)) returnToRow.current = button.id
    }
    try {
      const updated = threeSceneAdminRowSchema.parse(
        await request(
          `three-scenes/${encodeURIComponent(scene.id)}/visibility`,
          csrf,
          input,
          "PUT",
          signal,
        ),
      )
      if (signal.aborted) return
      setFeedback({
        key:
          updated.status === "published"
            ? "threeScenes.savedPublished"
            : "threeScenes.savedUnpublished",
        title: updated.title,
      })
      // Reconcile the bounded page: status and update time can change its membership or order.
      let refreshed: ThreeSceneList
      try {
        refreshed = await readPage(query, signal)
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof ApiError && error.status === 401) onExpired()
        else {
          keepRowFocus()
          setResult({ state: "failed" })
        }
        return
      }
      if (!signal.aborted) {
        keepRowFocus()
        setResult({ state: "ready", page: refreshed })
      }
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onExpired()
      else
        setFeedback({
          key:
            error instanceof ApiError && error.status === 409
              ? "threeScenes.conflict"
              : "threeScenes.saveFailed",
          error: true,
        })
    } finally {
      if (!signal.aborted) setSaving(false)
    }
  }

  const feedbackText = feedback ? t(feedback.key, { title: feedback.title ?? "" }) : ""
  const unpublishing = confirming?.status === "published"
  const emptyMessage = !page?.hasScenes
    ? "threeScenes.empty"
    : previous
      ? "threeScenes.emptyPage"
      : "threeScenes.noMatches"
  return (
    <section className="issues-list three-scenes-list" aria-labelledby={`${id}-results`}>
      <div className="issues-list-toolbar">
        <search className="three-scenes-search">
          <form
            onSubmit={(event) => {
              event.preventDefault()
              if (!saving) void load({ ...query, q: search.trim(), cursors: [] })
            }}
          >
            <div className="three-scenes-search-field">
              <Text as="label" size="2" weight="medium" htmlFor={`${id}-search`}>
                {t("threeScenes.searchLabel")}
              </Text>
              <TextField.Root
                id={`${id}-search`}
                type="search"
                maxLength={threeSceneListQuerySchema.shape.q.unwrap().maxLength ?? undefined}
                value={search}
                disabled={saving}
                onChange={(event) => setSearch(event.currentTarget.value)}
              />
            </div>
            <Button type="submit" variant="soft" disabled={saving}>
              {t("threeScenes.search")}
            </Button>
          </form>
        </search>
        <fieldset className="issues-list-filters" aria-label={t("threeScenes.filter")}>
          {filters.map((status) => (
            <Button
              key={status}
              type="button"
              variant={query.status === status ? "soft" : "ghost"}
              aria-pressed={query.status === status}
              disabled={saving}
              onClick={() => {
                if (query.status !== status) void load({ ...query, status, cursors: [] })
              }}
            >
              {t(status ? sceneStatusLabels[status] : "threeScenes.all")}
            </Button>
          ))}
        </fieldset>
        <div className="issues-list-actions">
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => void load(query)}
          >
            <ReloadIcon aria-hidden />
            {t("threeScenes.refresh")}
          </Button>
        </div>
      </div>
      <div className="issues-list-body three-scenes-results">
        <Heading as="h2" size="4" ref={heading} id={`${id}-results`} tabIndex={-1}>
          {t("threeScenes.results")}
        </Heading>
        <div className="three-scenes-feedback" role="status">
          {saving ? t("threeScenes.saving") : !feedback?.error && feedbackText}
        </div>
        <div className="three-scenes-feedback" role="alert">
          {feedback?.error && feedbackText}
        </div>
        <div className="three-scenes-feedback" role="alert">
          {result.state === "failed" && t("threeScenes.readFailed")}
        </div>
        <div className="three-scenes-result-state" role="status">
          {result.state === "loading"
            ? t("threeScenes.loading")
            : page &&
              (page.items.length
                ? t("threeScenes.count", { count: page.items.length })
                : t(emptyMessage))}
        </div>
        {page && page.items.length > 0 && (
          <ThreeScenesTable
            items={page.items}
            headingId={`${id}-results`}
            visibilityId={visibilityId}
            saving={saving}
            onCopy={(scene) => void copyLink(scene)}
            onConfirm={setConfirming}
          />
        )}
      </div>
      <div className="issues-list-footer">
        <fieldset className="issues-list-actions" aria-label={t("threeScenes.pagination")}>
          <Button
            type="button"
            variant="soft"
            aria-disabled={saving || result.state === "loading" || !previous}
            onClick={() => {
              if (!saving && result.state !== "loading" && previous)
                void load({ ...query, cursors: query.cursors.slice(0, -1) })
            }}
          >
            {t("issues.list.previous")}
          </Button>
          <Button
            type="button"
            variant="soft"
            aria-disabled={saving || next === undefined}
            onClick={() => {
              if (!saving && next !== undefined)
                void load({ ...query, cursors: [...query.cursors, next] })
            }}
          >
            {t("issues.list.next")}
          </Button>
        </fieldset>
      </div>
      <AlertDialog.Root
        open={Boolean(confirming)}
        onOpenChange={(open) => !open && setConfirming(undefined)}
      >
        {confirming && (
          <AlertDialog.Content
            className="three-scenes-confirmation"
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              const target = document.getElementById(visibilityId(confirming.id)) ?? heading.current
              target?.focus()
            }}
          >
            <AlertDialog.Title>
              {t(unpublishing ? "threeScenes.unpublishTitle" : "threeScenes.restoreTitle", {
                title: confirming.title,
              })}
            </AlertDialog.Title>
            <AlertDialog.Description>
              {t(unpublishing ? "threeScenes.unpublishHelp" : "threeScenes.restoreHelp")}
            </AlertDialog.Description>
            <Flex gap="3" justify="end" mt="4" wrap="wrap">
              <AlertDialog.Cancel>
                <Button variant="soft">{t("app.cancel")}</Button>
              </AlertDialog.Cancel>
              <AlertDialog.Action>
                <Button
                  color={unpublishing ? "red" : undefined}
                  onClick={() => void changeVisibility(confirming)}
                >
                  {t(unpublishing ? "threeScenes.unpublish" : "threeScenes.restore")}
                </Button>
              </AlertDialog.Action>
            </Flex>
          </AlertDialog.Content>
        )}
      </AlertDialog.Root>
    </section>
  )
}
