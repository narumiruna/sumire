import type { Chat } from "@narumitw/sumire-contracts"
import {
  ChatBubbleIcon,
  MagnifyingGlassIcon,
  PersonIcon,
  SpeakerLoudIcon,
} from "@radix-ui/react-icons"
import { Button, Code, Flex, Heading, Text, TextField } from "@radix-ui/themes"
import { useEffect, useId, useState } from "react"
import { ApiError, type Policy, request } from "./api.js"
import { t } from "./i18n.js"
import { countText } from "./status-text.js"
import { Prose } from "./surfaces.js"

export function observedName(chat?: Chat) {
  const name = chat?.name?.trim()
  return name && name !== String(chat?.id) ? name : ""
}

export function chatName(chat: Chat) {
  return (
    observedName(chat) ||
    (chat.type ? t("chat.unnamedType", { type: chat.type }) : t("chat.unnamed"))
  )
}

export type SelectedChatMetadata = { chat?: Chat; loading: boolean; error: string }

export function directoryPath(offset: number, query = "") {
  const params = new URLSearchParams({ offset: String(offset) })
  if (query.trim()) params.set("q", query.trim())
  return `chats?${params}`
}

function readError(error: unknown) {
  return error instanceof ApiError && error.status === 403
    ? "chat.metadataDenied"
    : "chat.metadataFailed"
}

type MetadataError = ReturnType<typeof readError> | ""

/** Access is defined by policy. The directory can only supply display metadata. */
export function useChatMetadata(
  active: boolean,
  revision: number,
  saved: Policy,
  onExpired: () => void,
) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{
    metadata: Map<number, Chat>
    error: MetadataError
  }>()
  // biome-ignore lint/correctness/useExhaustiveDependencies: A manual refresh replaces saved even when revision is unchanged. Retry also starts a new read.
  useEffect(() => {
    setResult(undefined)
    if (!active) return
    const controller = new AbortController()
    const { signal } = controller
    const metadata = new Map<number, Chat>()
    async function load() {
      try {
        for (let offset = 0; offset < 1000; offset += 100) {
          const page = await request<Chat[]>(
            directoryPath(offset),
            undefined,
            undefined,
            "GET",
            signal,
          )
          if (signal.aborted) return
          for (const chat of page) metadata.set(chat.id, chat)
          if (page.length < 100) break
        }
        setResult({ metadata, error: "" })
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof ApiError && error.status === 401) return onExpired()
        setResult({ metadata, error: readError(error) })
      }
    }
    void load()
    return () => controller.abort()
  }, [active, revision, saved, attempt, onExpired])
  return {
    metadata: result?.metadata,
    loading: active && !result,
    error: result?.error ? t(result.error) : "",
    retry: () => setAttempt((value) => value + 1),
  }
}

export function useChatDirectory(enabled: boolean, chat: string, onExpired: () => void) {
  const [page, setPage] = useState({ offset: 0, query: "" })
  const [revision, setRevision] = useState(0)
  const [knownChats, setKnownChats] = useState<Chat[]>([])
  const path = directoryPath(page.offset, page.query)
  const key = `${path}:${revision}`
  const [result, setResult] = useState<{ key: string; chats: Chat[]; error: MetadataError }>()
  const selectionKey = `${chat}:${revision}`
  const [selection, setSelection] = useState<{
    key: string
    chat?: Chat
    error: MetadataError
  }>()
  useEffect(() => {
    if (!enabled) {
      setKnownChats([])
      setResult(undefined)
      setSelection(undefined)
      return
    }
    const controller = new AbortController()
    void request<Chat[]>(path, undefined, undefined, "GET", controller.signal).then(
      (chats) => {
        if (controller.signal.aborted) return
        setResult({ key, chats, error: "" })
        setKnownChats((previous) => [
          ...new Map([...previous, ...chats].map((c) => [c.id, c])).values(),
        ])
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) return onExpired()
        setResult({ key, chats: [], error: readError(error) })
      },
    )
    return () => controller.abort()
  }, [enabled, key, path, onExpired])
  useEffect(() => {
    if (!enabled || !/^-?[1-9]\d*$/.test(chat) || !Number.isSafeInteger(Number(chat))) return
    const controller = new AbortController()
    void request<Chat[]>(
      `chats?id=${encodeURIComponent(chat)}`,
      undefined,
      undefined,
      "GET",
      controller.signal,
    ).then(
      (chats) => {
        if (controller.signal.aborted) return
        const metadata = chats.find((value) => String(value.id) === chat)
        setSelection({ key: selectionKey, chat: metadata, error: "" })
        if (metadata)
          setKnownChats((previous) => [
            ...new Map([...previous, metadata].map((c) => [c.id, c])).values(),
          ])
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) return onExpired()
        setSelection({ key: selectionKey, error: readError(error) })
      },
    )
    return () => controller.abort()
  }, [enabled, chat, selectionKey, onExpired])
  const current = enabled && result?.key === key ? result : undefined
  const selected = enabled && selection?.key === selectionKey ? selection : undefined
  return {
    chats: current?.chats ?? [],
    knownChats: enabled ? knownChats : [],
    loading: enabled && !current,
    error: current?.error ? t(current.error) : "",
    query: page.query,
    offset: page.offset,
    setQuery: (query: string) => setPage({ offset: 0, query }),
    setOffset: (offset: number) => setPage((value) => ({ ...value, offset })),
    refresh: () => setRevision((value) => value + 1),
    selected: {
      chat: selected?.chat,
      loading: Boolean(enabled && chat && !selected),
      error: selected?.error ? t(selected.error) : "",
    } satisfies SelectedChatMetadata,
  }
}

export type ChatDirectory = ReturnType<typeof useChatDirectory>

export function ChatSelector({
  directory,
  chat,
  onSelect,
  title = t("chat.find"),
}: {
  directory: ChatDirectory
  chat: string
  onSelect(chat: string): void
  title?: string | null
}) {
  const searchId = useId()
  return (
    <>
      <div className="directory-header">
        {title && (
          <Flex className="directory-heading" align="center" gap="2">
            <ChatBubbleIcon aria-hidden="true" />
            <Heading size="3">{title}</Heading>
          </Flex>
        )}
        <div className="directory-toolbar">
          <label className="directory-search" htmlFor={searchId}>
            <Text size="1" weight="medium">
              {t("chat.searchStored")}
            </Text>
            <TextField.Root
              id={searchId}
              value={directory.query}
              maxLength={128}
              onChange={(event) => directory.setQuery(event.target.value)}
              placeholder={t("chat.nameOrId")}
            >
              <TextField.Slot>
                <MagnifyingGlassIcon aria-hidden="true" />
              </TextField.Slot>
            </TextField.Root>
          </label>
        </div>
        <details className="directory-options">
          <summary>{t("chat.searchScope")}</summary>
          <Prose size="1" color="gray">
            {t("chat.directoryScope")}
          </Prose>
        </details>
        <div className="directory-result-status" aria-live="polite" aria-busy={directory.loading}>
          {directory.loading ? (
            <Text as="p" role="status">
              {t("chat.loading")}
            </Text>
          ) : directory.error ? (
            <>
              <Text as="p" role="alert">
                {directory.error}
              </Text>
              <Button onClick={directory.refresh}>{t("chat.retry")}</Button>
            </>
          ) : !directory.chats.length ? (
            <Text as="p">{directory.query ? t("chat.noSearchMatches") : t("chat.noObserved")}</Text>
          ) : (
            <Text as="p" size="1" color="gray">
              {t("chat.visibleCount", {
                visible: directory.chats.length,
                total: countText(directory.chats.length, "chat"),
              })}
            </Text>
          )}
        </div>
      </div>
      <div className="directory-list-region">
        {!directory.loading && !directory.error && (
          <ul className="chat-list" aria-label={t("chat.onPage")}>
            {directory.chats.map((value) => (
              <li key={value.id}>
                <Button
                  type="button"
                  variant="ghost"
                  className="directory-chat"
                  aria-current={chat === String(value.id) ? "true" : undefined}
                  aria-label={t("chat.identity", { name: chatName(value), id: value.id })}
                  onClick={() => onSelect(String(value.id))}
                >
                  <Flex asChild className="directory-chat-identity" align="start" gap="2">
                    <span>
                      {value.type === "private" ? (
                        <PersonIcon aria-hidden="true" />
                      ) : value.type === "channel" ? (
                        <SpeakerLoudIcon aria-hidden="true" />
                      ) : (
                        <ChatBubbleIcon aria-hidden="true" />
                      )}
                      <strong title={chatName(value)}>{chatName(value)}</strong>
                    </span>
                  </Flex>
                  <Text as="span" size="1" color="gray" className="directory-chat-meta">
                    <span>{value.type || t("chat.typeUnknown")}</span>
                    <Code variant="ghost">{value.id}</Code>
                  </Text>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <footer className="directory-footer">
        <Flex gap="2" wrap="wrap" align="center">
          {(directory.offset !== 0 ||
            directory.loading ||
            Boolean(directory.error) ||
            directory.chats.length >= 100) && (
            <>
              <Button
                variant="soft"
                disabled={directory.loading || directory.offset === 0}
                onClick={() => directory.setOffset(Math.max(0, directory.offset - 100))}
              >
                {t("chat.previousChats")}
              </Button>
              <Button
                variant="soft"
                disabled={
                  directory.loading || Boolean(directory.error) || directory.chats.length < 100
                }
                onClick={() => directory.setOffset(directory.offset + 100)}
              >
                {t("chat.nextChats")}
              </Button>
              <Text size="1" color="gray">
                {t("chat.page", { page: Math.floor(directory.offset / 100) + 1 })}
              </Text>
            </>
          )}
          <Button
            variant="ghost"
            className="navigation-control"
            disabled={directory.loading}
            onClick={directory.refresh}
          >
            {t("chat.refresh")}
          </Button>
        </Flex>
      </footer>
    </>
  )
}
