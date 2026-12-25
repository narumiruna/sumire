import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  createChatAttachmentTools,
  type SaveChatAttachment,
} from "../src/agent/durable/chat-attachments.js"
import { RestrictedExecutionEnv } from "../src/agent/just-bash.js"
import { createMountSpec } from "../src/agent/restricted-filesystem.js"
import type { Settings } from "../src/config/settings.js"
import type { Logger } from "../src/logging.js"
import { attachmentMetadata, ChatAttachmentIndex } from "../src/telegram/chat-attachments.js"
import { TelegramDownloadTooLargeError } from "../src/telegram/files.js"

const mocks = vi.hoisted(() => ({
  pending: { requestId: "request", sceneAdmission: { topicId: 7 } } as
    | { requestId: string; sceneAdmission: { topicId: number } }
    | undefined,
  download: vi.fn(),
}))
vi.mock("@earendil-works/pi-durable", () => ({ defineTool: (tool: unknown) => tool }))
vi.mock("grammy", () => ({ Api: class {} }))
vi.mock("../src/agent/durable/live-pending.js", () => ({
  livePendingRequest: async () => mocks.pending,
}))
vi.mock("../src/telegram/files.js", () => ({
  downloadTelegramFile: mocks.download,
  TelegramDownloadTooLargeError: class extends Error {},
}))

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
  mocks.pending = { requestId: "request", sceneAdmission: { topicId: 7 } }
  mocks.download.mockReset()
})

function message(id = 10, chatId = -100, topicId: number | undefined = 7) {
  return {
    message_id: id,
    message_thread_id: topicId,
    date: 100,
    chat: { id: chatId },
    from: { username: "alice" },
    caption: "Cindy reference",
    document: { file_id: "private-file-id", file_name: "cindy.png", mime_type: "image/png" },
  }
}
async function setup(overrides: Partial<Settings> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "chat-attachments-"))
  roots.push(root)
  const index = new ChatAttachmentIndex(root)
  index.recordMessage(message())
  const authorize = vi.fn()
  const save = vi.fn<SaveChatAttachment>(async () => "/workspace/telegram-attachments/saved.png")
  const tools = createChatAttachmentTools(
    index,
    {
      botToken: "private-test-token",
      botImageInputEnabled: true,
      botDocumentInputEnabled: true,
      botImageMaxBytes: 1024,
      botDocumentMaxBytes: 2048,
      ...overrides,
    } as Settings,
    -100,
    authorize,
    {} as Logger,
    save,
  )
  const call = (name: string, args: object, signal?: AbortSignal) => {
    const tool = tools.find((candidate) => candidate.name === name)
    if (!tool) throw new Error("Missing tool")
    return tool.execute(
      args as never,
      { commit: (fn: (tx: object) => unknown) => fn({}) } as never,
      { abortSignal: signal } as never,
    )
  }
  return { root, index, call, authorize, save }
}

describe("chat attachment metadata", () => {
  it("persists searchable metadata without exposing Telegram IDs or tokens", async () => {
    const { root, index } = await setup()
    const records = new ChatAttachmentIndex(root).search(-100, 7, "CINDY")
    expect(records).toHaveLength(1)
    expect(index.search(-100, 7, "alice")).toHaveLength(1)
    expect(index.search(-100, 7, "not-found")).toEqual([])
    const record = records[0]
    if (!record) throw new Error("Missing indexed attachment")
    expect(attachmentMetadata(record)).not.toHaveProperty("fileId")
  })
  it("isolates chats, topics, and the non-topic scope", async () => {
    const { index } = await setup()
    expect(index.find(-101, 7, 10)).toBeUndefined()
    expect(index.find(-100, 8, 10)).toBeUndefined()
    expect(index.find(-100, null, 10)).toBeUndefined()
    // Explicitly omit the topic instead of using the helper's default.
    index.recordMessage({ ...message(12), message_thread_id: undefined })
    expect(index.find(-100, null, 12)?.messageId).toBe(12)
  })
  it("updates duplicates, paginates, and bounds retained records", async () => {
    const { index, root } = await setup()
    // Seed in one transaction so the retention test doesn't require 1000 fsyncs.
    const db = new DatabaseSync(path.join(root, "-100", "attachments-index", "index.sqlite"))
    db.exec("BEGIN")
    const insert = db.prepare(
      "INSERT OR REPLACE INTO attachments VALUES (?, 7, 100, '', '', 'cindy.png', 'image/png', 'file', NULL, 'image')",
    )
    for (let id = 1; id <= 1001; id++) insert.run(id)
    db.exec("COMMIT")
    db.close()
    index.recordMessage(message(1002))
    expect(index.find(-100, 7, 1)).toBeUndefined()
    expect(index.find(-100, 7, 2)).toBeUndefined()
    expect(index.search(-100, 7)).toHaveLength(20)
    expect(index.search(-100, 7)[0]?.messageId).toBe(1002)
    expect(index.search(-100, 7, "", 983)[0]?.messageId).toBe(982)
    index.recordMessage({ ...message(1002), caption: "updated" })
    expect(index.find(-100, 7, 1002)?.caption).toBe("updated")
  })
  it("ignores malformed messages and indexes photos and generic documents", async () => {
    const { index } = await setup()
    index.recordMessage({
      ...message(11),
      photo: [
        { file_id: "small", width: 1, height: 1 },
        { file_id: "large", width: 20, height: 20 },
      ],
      document: undefined,
    })
    expect(index.find(-100, 7, 11)?.fileId).toBe("large")
    index.recordMessage({ ...message(12), document: { file_id: "doc", file_name: "report.pdf" } })
    expect(index.find(-100, 7, 12)?.kind).toBe("document")
    index.recordMessage({ ...message(13), document: { file_id: "" } })
    expect(index.find(-100, 7, 13)).toBeUndefined()
  })
})

describe("chat attachment tools", () => {
  it("lists metadata only and never downloads during search", async () => {
    const { call } = await setup()
    const result = await call("search_chat_attachments", { query: "Cindy" })
    expect(JSON.stringify(result)).toContain("cindy.png")
    expect(JSON.stringify(result)).not.toContain("private-file-id")
    expect(mocks.download).not.toHaveBeenCalled()
  })
  it("rejects missing live requests, cross-topic IDs, and caller-supplied scope", async () => {
    const { call } = await setup()
    expect(await call("read_chat_attachment", { message_id: 10, chat_id: -101 })).toHaveProperty(
      "isError",
      true,
    )
    mocks.pending = { requestId: "request", sceneAdmission: { topicId: 8 } }
    expect(await call("read_chat_attachment", { message_id: 10 })).toHaveProperty("isError", true)
    mocks.pending = undefined
    expect(await call("search_chat_attachments", {})).toHaveProperty("isError", true)
    expect(mocks.download).not.toHaveBeenCalled()
  })
  it("returns image content and saves original bytes using a generated safe filename", async () => {
    const { call, index, save } = await setup()
    index.recordMessage({
      ...message(),
      document: {
        file_id: "private-file-id",
        file_name: "../../escape.png",
        mime_type: "image/png",
      },
    })
    mocks.download.mockResolvedValue(new Uint8Array([1, 2, 3]))
    const result = await call("read_chat_attachment", { message_id: 10 })
    expect(result).toHaveProperty(
      "output",
      expect.arrayContaining([
        expect.objectContaining({ type: "image", mimeType: "image/png", data: "AQID" }),
      ]),
    )
    expect(save.mock.calls[0]?.[0]).toMatch(/^telegram-10-[a-f0-9-]+\.png$/)
    expect(JSON.stringify(result)).not.toContain("private-file-id")
  })
  it("does not download revoked tools or save after request cancellation", async () => {
    const { call, authorize, save } = await setup()
    authorize.mockImplementation(() => {
      throw new Error("revoked")
    })
    await expect(call("read_chat_attachment", { message_id: 10 })).rejects.toThrow("revoked")
    expect(mocks.download).not.toHaveBeenCalled()
    authorize.mockImplementation(() => {})
    mocks.download.mockImplementation(async () => {
      mocks.pending = undefined
      return new Uint8Array([1])
    })
    expect(await call("read_chat_attachment", { message_id: 10 })).toHaveProperty("isError", true)
    expect(save).not.toHaveBeenCalled()
  })
  it("honors disabled input types without downloading", async () => {
    const { call } = await setup({ botImageInputEnabled: false })
    expect(await call("read_chat_attachment", { message_id: 10 })).toHaveProperty("isError", true)
    expect(mocks.download).not.toHaveBeenCalled()
  })
  it("returns only a Native workspace path for documents without emitting model image content", async () => {
    const { call, index, save, root, authorize } = await setup()
    const env = new RestrictedExecutionEnv(
      await createMountSpec(path.join(root, "native-workspace"), []),
      authorize,
    )
    save.mockImplementation((name, bytes, signal) => env.saveAttachment(name, bytes, signal))
    index.recordMessage({
      ...message(11),
      document: { file_id: "doc", file_name: "report.pdf", mime_type: "application/pdf" },
    })
    mocks.download.mockResolvedValue(new Uint8Array([1]))
    const result = await call("read_chat_attachment", { message_id: 11 })
    expect(JSON.stringify(result)).toMatch(
      /\/workspace\/telegram-attachments\/telegram-11-[a-f0-9-]+\.pdf/,
    )
    expect(JSON.stringify(result)).not.toContain(root)
    expect(result.output?.some((item) => item.type === "image")).toBe(false)
    expect(save).toHaveBeenCalledOnce()
    expect(mocks.download.mock.calls[0]?.[3]).toBe(2048)
  })
  it("rejects an aborted request before downloading", async () => {
    const { call, save } = await setup()
    const controller = new AbortController()
    controller.abort(new Error("cancelled"))
    await expect(
      call("read_chat_attachment", { message_id: 10 }, controller.signal),
    ).rejects.toThrow("cancelled")
    expect(mocks.download).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })
  it("uses the bounded Telegram downloader and does not leak upstream errors", async () => {
    const { call } = await setup()
    mocks.download.mockRejectedValue(new TelegramDownloadTooLargeError("private-test-token"))
    const result = await call("read_chat_attachment", { message_id: 10 })
    expect(JSON.stringify(result)).toContain("configured byte limit")
    expect(JSON.stringify(result)).not.toContain("private-test-token")
    expect(mocks.download.mock.calls[0]?.[3]).toBe(1024)
  })
})
