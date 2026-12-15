import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { validateBotSessionState } from "../durable/state.js"
import { readSessionDoc } from "./migration-source.js"
import { deliverySchema, sessionRequest } from "./session.js"
import { inputDigest, type recovery, type WorkScope } from "./wire.js"

const input = z.strictObject({
  conversationId: z.int().positive(),
  requestId: z.uuid(),
  digest: z.hash("sha256"),
  target: z.uuid().optional(),
})
const outbox = z.object({
  pending: z.array(
    z.object({
      requestId: z.uuid(),
      conversationId: z.int().positive(),
      delivery: deliverySchema,
      relatedRequestIds: z.array(z.uuid()).optional(),
    }),
  ),
})
const filename = (directory: string) => path.join(directory, "authorizations.sqlite")

/** The original, closed Node database is the sole source of pre-cutover grants.
 * Never infer a missing grant from the Worker that is requesting execution. */
export function prepareGrants(
  directory: string,
  chatId: number,
  identity: string,
  sealed: boolean,
  source?: DatabaseSync,
) {
  const file = filename(directory)
  if (sealed && !existsSync(file)) throw new Error("Missing chat authorization database")
  const db = new DatabaseSync(file)
  try {
    if (!sealed && !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='owner'").get()) {
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE owner(chat INTEGER PRIMARY KEY, identity TEXT NOT NULL) STRICT;
        CREATE TABLE executions(task INTEGER PRIMARY KEY) STRICT;
        CREATE TABLE grants(request TEXT PRIMARY KEY, conversation INTEGER NOT NULL,
          epoch INTEGER NOT NULL, selection TEXT, source INTEGER, status INTEGER) STRICT;`)
      db.prepare("INSERT INTO owner VALUES (?, ?)").run(chatId, identity)
      if (source) {
        const saved = validateBotSessionState(readSessionDoc(source, "sumire.session"))
        const pending = readSessionDoc(source, "sumire.outbox")
        if (/^admin:\d+$/.test(saved.trustKey)) {
          const epoch = Number(saved.trustKey.slice(6))
          const insert = db.prepare("INSERT INTO grants VALUES (?, ?, ?, NULL, ?, ?)")
          for (const item of pending ? outbox.parse(pending).pending : [])
            for (const request of [item.requestId, ...(item.relatedRequestIds ?? [])])
              insert.run(
                request,
                item.conversationId,
                epoch,
                item.delivery.sourceMessageId,
                item.delivery.statusMessageId ?? null,
              )
          // A private queued input can be admitted without a delivery intent.
          // Only the original, stopped source can attest to these submissions.
          const live = source.prepare(`SELECT request_id, conversation_id FROM submissions
            WHERE status IN ('queued','placed') AND json_extract(record,'$.type')='input'`)
          const exists = db.prepare("SELECT conversation FROM grants WHERE request=?")
          for (const row of live.iterate()) {
            const request = z.uuid().parse(row.request_id)
            const id = z.int().positive().parse(row.conversation_id)
            const prior = exists.get(request)
            if (!prior) insert.run(request, id, epoch, null, null)
            else if (prior.conversation !== id) throw new Error("Conflicting submission identity")
          }
        }
      }
      db.exec("COMMIT")
    }
    if (verifyOwner(db, chatId) !== identity) throw new Error("Chat migration identity mismatch")
  } finally {
    db.close()
  }
}

function verifyOwner(db: DatabaseSync, chat: number) {
  const row = db.prepare("SELECT chat,identity FROM owner").get()
  if (row?.chat !== chat) throw new Error("Wrong authorization database")
  db.prepare(
    "SELECT request, conversation, epoch, selection, source, status FROM grants LIMIT 0",
  ).all()
  db.prepare("SELECT task FROM executions LIMIT 0").all()
  return row.identity
}

export function verifyPending(
  directory: string,
  chat: number,
  identity: string,
  state: z.infer<typeof recovery>,
) {
  const db = new DatabaseSync(filename(directory), { readOnly: true })
  try {
    if (verifyOwner(db, chat) !== identity) throw new Error("Chat identity changed")
    const check = db.prepare("SELECT epoch FROM grants WHERE request=? AND conversation=?")
    for (const item of state.pending) {
      for (const request of [item.requestId, ...(item.relatedRequestIds ?? [])]) {
        const grant = check.get(request, item.conversationId)
        if (!grant || `admin:${grant.epoch}` !== state.trustKey)
          throw new Error("Missing pending authorization")
      }
    }
  } finally {
    db.close()
  }
}

export class Grants {
  private readonly db: DatabaseSync
  private readonly issued = new Map<
    string,
    {
      conversation?: number
      message?: number
      source?: number
      status?: number
      digest: string
      timer: NodeJS.Timeout
    }
  >()
  constructor(
    directory: string,
    chat: number,
    private readonly epoch: number,
    private readonly selection: string,
  ) {
    this.db = new DatabaseSync(filename(directory), { open: false })
    if (!existsSync(filename(directory))) throw new Error("Missing chat authorizations")
    this.db.open()
    try {
      verifyOwner(this.db, chat)
    } catch (error) {
      this.close()
      throw error
    }
  }

  // Only an outgoing Node submission can mint a permit. Do not accept a
  // Worker-generated ID, even from a currently authenticated owner.
  issue(data: unknown, authorize: () => void) {
    const request = sessionRequest.parse(data)
    const { call } = request
    if (
      call.method !== "prompt" &&
      call.method !== "steerPending" &&
      call.method !== "steer" &&
      call.method !== "followUp"
    )
      return request
    authorize()
    if (request.requestId || this.issued.size >= 128)
      throw new Error("Invalid or excessive admissions")
    const requestId = randomUUID()
    const content = call.images?.length
      ? [{ type: "text", text: call.text }, ...call.images]
      : call.text
    const delivery = "delivery" in call ? call.delivery : undefined
    const timer = setTimeout(() => this.issued.delete(requestId), 60_000).unref()
    this.issued.set(requestId, {
      conversation: request.childId ?? request.conversationId,
      message: call.method === "steerPending" ? call.messageId : undefined,
      source: delivery?.sourceMessageId,
      status: delivery?.statusMessageId,
      digest: inputDigest(content),
      timer,
    })
    return { ...request, requestId }
  }

  abandon(id?: string) {
    if (!id) return
    clearTimeout(this.issued.get(id)?.timer)
    this.issued.delete(id)
  }

  admit(data: unknown) {
    const { requestId, conversationId, digest, target } = input.parse(data)
    const permit = this.issued.get(requestId)
    this.abandon(requestId)
    if (!permit || permit.digest !== digest) throw new Error("Unknown or mismatched admission")
    if (permit.message !== undefined) {
      if (!target) throw new Error("Missing steer target")
      this.check({ conversationId, requests: [target] })
      if (
        !this.db
          .prepare("SELECT 1 FROM grants WHERE request=? AND (source=? OR status=?)")
          .get(target, permit.message, permit.message)
      )
        throw new Error("Wrong steer target")
    } else if (target || permit.conversation !== conversationId)
      throw new Error("Wrong conversation")
    this.db
      .prepare("INSERT INTO grants VALUES (?, ?, ?, ?, ?, ?)")
      .run(
        requestId,
        conversationId,
        this.epoch,
        this.selection,
        permit.source ?? null,
        permit.status ?? null,
      )
  }

  check({ conversationId, requests }: WorkScope) {
    const authorized =
      this.db.prepare(`SELECT 1 FROM grants WHERE request=? AND conversation=? AND epoch=?
      AND (selection IS NULL OR selection=?)`)
    if (
      !requests.length ||
      requests.some((id) => !authorized.get(id, conversationId, this.epoch, this.selection))
    )
      throw new Error("Unknown or stale work authorization")
  }

  // Pi task IDs are immutable within this chat. Claim before crossing an
  // unsafe boundary; a missing receipt never authorizes a second attempt.
  claim(taskId: number) {
    this.db.prepare("INSERT INTO executions VALUES (?)").run(taskId)
  }

  close() {
    for (const id of this.issued.keys()) this.abandon(id)
    this.db.close()
  }
}
