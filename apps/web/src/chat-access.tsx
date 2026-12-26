import type { Chat } from "@narumitw/sumire-contracts"
import { isChatAllowed, isChatApproved } from "@narumitw/sumire-policy"
import { MagnifyingGlassIcon } from "@radix-ui/react-icons"
import { Badge, Button, Code, Flex, Text, TextField } from "@radix-ui/themes"
import { useEffect, useRef, useState } from "react"
import type { Policy } from "./api.js"
import { observedName, useChatMetadata } from "./chat-directory.js"
import { t } from "./i18n.js"
import { withChatAccess } from "./policy-changes.js"
import { Prose, SettingsSection } from "./surfaces.js"

const pageSize = 20

function accessIds(saved: Policy, draft: Policy) {
  return [
    ...new Set([...saved.groups, ...saved.privateUsers, ...draft.groups, ...draft.privateUsers]),
  ].sort((a, b) => a - b)
}

function chatType(id: number, type?: string) {
  if (id > 0) return t("chat.private")
  if (type === "channel") return t("chat.channel")
  if (type === "supergroup") return t("access.supergroup")
  if (type === "group") return t("access.group")
  return t("access.groupOrChannel")
}

function accessState(policy: Policy, id: number) {
  if (!isChatApproved(policy, id)) return "unapproved"
  return isChatAllowed(policy, id) ? "enabled" : "paused"
}

function withAccessState(
  policy: Policy,
  id: number,
  state: ReturnType<typeof accessState>,
): Policy {
  if (state === "unapproved") return withChatAccess(policy, id, false)
  const approved = isChatApproved(policy, id) ? policy : withChatAccess(policy, id, true)
  const paused = approved.pausedChatIds.filter((value) => value !== id)
  return { ...approved, pausedChatIds: state === "paused" ? [...paused, id] : paused }
}

function ChatRow({
  id,
  chat,
  saved,
  policy,
  onChange,
}: {
  id: number
  chat?: Chat
  saved: Policy
  policy: Policy
  onChange(value: Policy): void
}) {
  const firstAction = useRef<HTMLButtonElement>(null)
  const before = accessState(saved, id)
  const after = accessState(policy, id)
  const added = before === "unapproved"
  const changed = before !== after
  const undo = !added && changed
  const resume = after === "paused"
  const row = `access-chat-${id}`
  return (
    // biome-ignore lint/a11y/noRedundantRoles: Preserve row semantics in the stacked layout.
    <tr data-chat-id={id} role="row">
      {/* biome-ignore lint/a11y/noRedundantRoles: Preserve row-header semantics in the stacked layout. */}
      <th scope="row" role="rowheader" id={row} headers="access-name">
        <bdi>{observedName(chat) || t("chat.unnamed")}</bdi>
        <Code variant="ghost" size="2">
          {id}
        </Code>
      </th>
      {/* biome-ignore lint/a11y/noRedundantRoles: Preserve cell semantics in the stacked layout. */}
      <td role="cell" headers={`${row} access-type`}>
        {chatType(id, chat?.type)}
      </td>
      {/* biome-ignore lint/a11y/noRedundantRoles: Preserve cell semantics in the stacked layout. */}
      <td role="cell" headers={`${row} access-status`}>
        <Flex direction="column" align="start" gap="1">
          <Badge color={before === "enabled" ? "green" : "gray"}>
            {t(
              added
                ? "access.savedUnapproved"
                : before === "paused"
                  ? "access.savedPaused"
                  : "access.savedEnabled",
            )}
          </Badge>
          {changed && (
            <Badge color="orange">
              {t(
                after === "unapproved"
                  ? "access.draftRevoked"
                  : resume
                    ? "access.draftPaused"
                    : "access.draftEnabled",
              )}
            </Badge>
          )}
        </Flex>
      </td>
      {/* biome-ignore lint/a11y/noRedundantRoles: Preserve cell semantics in the stacked layout. */}
      <td role="cell" headers={`${row} access-actions`}>
        <Flex gap="2" wrap="wrap">
          <Button
            ref={firstAction}
            type="button"
            variant="soft"
            aria-label={t(undo ? "access.undoId" : resume ? "access.resumeId" : "access.pauseId", {
              id,
            })}
            onClick={() =>
              onChange(withAccessState(policy, id, undo ? before : resume ? "enabled" : "paused"))
            }
          >
            {t(undo ? "access.undo" : resume ? "access.resume" : "access.pause")}
          </Button>
          {after !== "unapproved" && (
            <Button
              type="button"
              variant="outline"
              color={added ? "gray" : "red"}
              aria-label={t(added ? "access.undoId" : "access.revokeId", { id })}
              onClick={() => {
                if (added) document.getElementById("access-id-input")?.focus()
                else firstAction.current?.focus()
                onChange(withAccessState(policy, id, "unapproved"))
              }}
            >
              {t(added ? "access.undo" : "access.revoke")}
            </Button>
          )}
        </Flex>
      </td>
    </tr>
  )
}

export function ChatAccess({
  policy,
  saved,
  target,
  active,
  revision,
  onChange,
  onPending,
  onReview,
  onExpired,
}: {
  policy: Policy
  saved: Policy
  target: string
  active: boolean
  revision: number
  onChange(value: Policy): void
  onPending(value: boolean): void
  onReview(): void
  onExpired(): void
}) {
  const directory = useChatMetadata(active, revision, saved, onExpired)
  const input = useRef<HTMLInputElement>(null)
  const scroll = useRef<HTMLElement>(null)
  const [draft, setDraft] = useState("")
  const [error, setError] = useState<"" | "access.duplicate" | "access.invalidId">("")
  const [query, setQuery] = useState(target)
  const [page, setPage] = useState(0)
  useEffect(() => {
    setQuery(target)
    setPage(0)
  }, [target])
  const ids = accessIds(saved, policy)
  const search = query.trim().toLowerCase()
  const matches = ids.filter(
    (id) =>
      !search ||
      String(id) === search ||
      observedName(directory.metadata?.get(id)).toLowerCase().includes(search),
  )
  const lastPage = Math.max(0, Math.ceil(matches.length / pageSize) - 1)
  const currentPage = Math.min(page, lastPage)
  const offset = currentPage * pageSize
  const visible = matches.slice(offset, offset + pageSize)
  function goToPage(next: number) {
    setPage(next)
    scroll.current?.scrollTo(0, 0)
    scroll.current?.focus()
  }
  function editId(value: string) {
    setDraft(value)
    setError("")
    onPending(Boolean(value))
  }
  return (
    <SettingsSection
      id="chat-access-management"
      className="chat-access"
      tabIndex={-1}
      title={t("access.title")}
      description={t("access.description")}
    >
      <form
        method="post"
        aria-label={t("access.approveLabel")}
        onSubmit={(event) => {
          event.preventDefault()
          const value = draft.trim()
          const id = Number(value)
          if (!/^-?[1-9]\d*$/.test(value) || !Number.isSafeInteger(id)) {
            setError("access.invalidId")
            input.current?.focus()
            return
          }
          if (ids.includes(id)) {
            setError("access.duplicate")
            input.current?.focus()
            return
          }
          const next = withChatAccess(policy, id, true)
          setQuery("")
          setPage(Math.floor(accessIds(saved, next).indexOf(id) / pageSize))
          editId("")
          onChange(next)
          onReview()
        }}
      >
        <Prose id="access-id-hint" size="2" color="gray">
          {t("access.idHint")}
        </Prose>
        <Flex align="end" gap="2" wrap="wrap">
          <label htmlFor="access-id-input">
            {t("access.idInput")}
            <TextField.Root
              id="access-id-input"
              ref={input}
              name="chatId"
              required
              value={draft}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? "access-id-hint access-id-error" : "access-id-hint"}
              onChange={(event) => editId(event.target.value)}
            />
          </label>
          <Button type="submit">{t("access.reviewApproval")}</Button>
          {draft && (
            <Button
              type="button"
              variant="soft"
              onClick={() => {
                editId("")
                input.current?.focus()
              }}
            >
              {t("access.clearInput")}
            </Button>
          )}
        </Flex>
        {error && (
          <Text as="p" id="access-id-error" role="alert" color="red" size="2">
            {t(error)}
          </Text>
        )}
      </form>
      <search>
        <label htmlFor="access-search">
          {t("chat.search")}
          <TextField.Root
            id="access-search"
            name="search"
            type="search"
            autoComplete="off"
            spellCheck={false}
            placeholder={t("chat.nameOrId")}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setPage(0)
            }}
          >
            <TextField.Slot>
              <MagnifyingGlassIcon aria-hidden="true" />
            </TextField.Slot>
          </TextField.Root>
        </label>
      </search>
      {directory.error && (
        <Flex gap="2" align="center" wrap="wrap">
          <Text role="alert" color="red">
            {directory.error}
          </Text>
          <Button type="button" variant="soft" onClick={directory.retry}>
            {t("chat.retryMetadata")}
          </Button>
        </Flex>
      )}
      <Prose role="status" size="2" color="gray">
        {!ids.length
          ? t("access.empty")
          : matches.length
            ? t("access.range", {
                start: offset + 1,
                end: offset + visible.length,
                count: matches.length,
              })
            : directory.loading
              ? t("chat.loading")
              : t("chat.noSearchMatchesShort")}
      </Prose>
      <section
        ref={scroll}
        className="chat-access-scroll"
        aria-labelledby="access-caption"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to scroll long pages of chats.
        tabIndex={0}
      >
        <table>
          <caption className="visually-hidden" id="access-caption">
            {t("access.title")}
          </caption>
          {/* biome-ignore lint/a11y/noRedundantRoles: Preserve header semantics in the stacked layout. */}
          <thead role="rowgroup">
            <tr>
              <th scope="col" id="access-name">
                {t("access.nameId")}
              </th>
              <th scope="col" id="access-type">
                {t("access.type")}
              </th>
              <th scope="col" id="access-status">
                {t("chat.accessFilter")}
              </th>
              <th scope="col" id="access-actions">
                {t("chat.actions")}
              </th>
            </tr>
          </thead>
          {/* biome-ignore lint/a11y/noRedundantRoles: Preserve table semantics in the stacked layout. */}
          <tbody role="rowgroup">
            {visible.map((id) => (
              <ChatRow
                key={id}
                id={id}
                chat={directory.metadata?.get(id)}
                saved={saved}
                policy={policy}
                onChange={onChange}
              />
            ))}
          </tbody>
        </table>
      </section>
      {lastPage > 0 && (
        <Flex asChild gap="2" mt="3" align="center" wrap="wrap">
          <nav aria-label={t("chat.pagination")}>
            <Button
              type="button"
              variant="soft"
              disabled={currentPage === 0}
              onClick={() => goToPage(currentPage - 1)}
            >
              {t("access.previous")}
            </Button>
            <Text size="2">{t("chat.page", { page: currentPage + 1 })}</Text>
            <Button
              type="button"
              variant="soft"
              disabled={currentPage === lastPage}
              onClick={() => goToPage(currentPage + 1)}
            >
              {t("access.next")}
            </Button>
          </nav>
        </Flex>
      )}
    </SettingsSection>
  )
}
