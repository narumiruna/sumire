import { chmodSync, mkdirSync } from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { selectImageReference, type TelegramMessageLike } from "./messages.js"

const fileSchema = z.object({
  file_id: z.string().min(1).max(512),
  file_name: z.string().max(1024).optional(),
  mime_type: z.string().max(200).optional(),
  file_size: z.number().int().nonnegative().optional(),
})
const messageSchema = z.object({
  message_id: z.number().int().positive(),
  message_thread_id: z.number().int().positive().optional(),
  date: z.number().int().nonnegative(),
  caption: z.string().optional(),
  chat: z.object({ id: z.number().int().safe() }),
  from: z.object({ username: z.string().optional() }).optional(),
  photo: z
    .array(
      z.object({
        file_id: z.string().min(1).max(512),
        file_size: z.number().int().nonnegative().optional(),
        width: z.number(),
        height: z.number(),
      }),
    )
    .optional(),
  document: fileSchema.optional(),
})

export interface ChatAttachment {
  messageId: number
  topicId: number | null
  date: number
  caption: string
  sender: string
  filename: string
  mediaType: string
  fileId: string
  fileSize?: number
  kind: "image" | "document"
}

/** Private, bounded metadata only. Telegram remains the file store; no token or download URL is saved. */
export class ChatAttachmentIndex {
  constructor(private readonly root: string) {}

  private use<T>(chatId: number, operation: (db: DatabaseSync) => T): T {
    if (!Number.isSafeInteger(chatId) || chatId === 0) throw new Error("Invalid chat ID")
    const directory = path.join(this.root, String(chatId), "attachments-index")
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const file = path.join(directory, "index.sqlite")
    const db = new DatabaseSync(file)
    try {
      chmodSync(file, 0o600)
      db.exec(`CREATE TABLE IF NOT EXISTS attachments (
        message_id INTEGER PRIMARY KEY, topic_id INTEGER, date INTEGER NOT NULL,
        caption TEXT NOT NULL, sender TEXT NOT NULL, filename TEXT NOT NULL,
        media_type TEXT NOT NULL, file_id TEXT NOT NULL, file_size INTEGER, kind TEXT NOT NULL
      )`)
      return operation(db)
    } finally {
      db.close()
    }
  }

  recordMessage(value: unknown): void {
    const parsed = messageSchema.safeParse(value)
    if (!parsed.success) return
    const message = parsed.data
    const image = selectImageReference(message as TelegramMessageLike)
    const document = message.document
    const file =
      image ??
      (document
        ? {
            fileId: document.file_id,
            filename: document.file_name ?? "telegram-document",
            mediaType: document.mime_type ?? "application/octet-stream",
            fileSize: document.file_size,
          }
        : undefined)
    if (!file) return
    this.use(message.chat.id, (db) => {
      db.prepare(`INSERT OR REPLACE INTO attachments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        message.message_id,
        message.message_thread_id ?? null,
        message.date,
        (message.caption ?? "").slice(0, 1000),
        (message.from?.username ?? "").slice(0, 100),
        file.filename.slice(0, 200),
        file.mediaType,
        file.fileId,
        file.fileSize ?? null,
        image ? "image" : "document",
      )
      db.exec(`DELETE FROM attachments WHERE message_id NOT IN
        (SELECT message_id FROM attachments ORDER BY message_id DESC LIMIT 1000)`)
    })
  }

  search(
    chatId: number,
    topicId: number | null,
    query = "",
    before = Number.MAX_SAFE_INTEGER,
  ): ChatAttachment[] {
    return this.use(chatId, (db) =>
      db
        .prepare(`SELECT * FROM attachments
      WHERE topic_id IS ? AND message_id < ? AND (
        instr(lower(filename), lower(?)) > 0 OR instr(lower(caption), lower(?)) > 0
        OR instr(lower(sender), lower(?)) > 0)
      ORDER BY message_id DESC LIMIT 20`)
        .all(topicId, before, query, query, query)
        .map(rowToRecord),
    )
  }

  find(chatId: number, topicId: number | null, messageId: number): ChatAttachment | undefined {
    return this.use(chatId, (db) => {
      const row = db
        .prepare("SELECT * FROM attachments WHERE topic_id IS ? AND message_id = ?")
        .get(topicId, messageId)
      return row ? rowToRecord(row) : undefined
    })
  }
}

function rowToRecord(row: Record<string, unknown>): ChatAttachment {
  return {
    messageId: Number(row.message_id),
    topicId: row.topic_id === null ? null : Number(row.topic_id),
    date: Number(row.date),
    caption: String(row.caption),
    sender: String(row.sender),
    filename: String(row.filename),
    mediaType: String(row.media_type),
    fileId: String(row.file_id),
    ...(row.file_size === null ? {} : { fileSize: Number(row.file_size) }),
    kind: row.kind === "image" ? "image" : "document",
  }
}

export function attachmentMetadata({ fileId: _fileId, ...metadata }: ChatAttachment) {
  return metadata
}
