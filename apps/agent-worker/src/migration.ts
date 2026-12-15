import { Buffer } from "node:buffer"
import { createHash, randomUUID } from "node:crypto"
import type { DurableObjectStorage, SqlStorage } from "@cloudflare/workers-types"
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import { CURRENT_SQLITE_SCHEMA_VERSION } from "@earendil-works/pi-durable/storage/sqlite"
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare"
import { z } from "zod"
import { recoveryItem } from "../../bot/src/agent/bridge/wire.js"
import { largeRows, tables } from "./large-rows.js"

const packetBytes = 128 * 1024
const maxPackets = (50 * 1024 * 1024) / packetBytes

const identity = {
  version: z.literal(1),
  id: z.uuid(),
  source: z.hash("sha256").nullable(),
  session: z.string().min(1).max(256).nullable(),
}
const cursor = z.int().nonnegative()
const progress = z.strictObject({ ...identity, seal: z.uuid().nullable(), next: cursor })
type Progress = z.infer<typeof progress>
const pending = { ...identity, seal: z.null() }
const command = z.discriminatedUnion("op", [
  z.strictObject({ ...pending, op: z.literal("begin") }),
  z.strictObject({ ...identity, op: z.literal("verify"), seal: z.uuid() }),
  z.strictObject({ ...pending, op: z.literal("finish"), index: cursor }),
  z.strictObject({
    ...pending,
    op: z.literal("packet"),
    index: cursor,
    body: z
      .base64()
      .min(1)
      .max(4 * Math.ceil(packetBytes / 3)),
    last: z.boolean(),
  }),
])

function status(sql: SqlStorage): Progress | undefined {
  if (!sql.exec("SELECT name FROM sqlite_schema WHERE name='sumire_migration'").toArray().length)
    return undefined
  return progress.parse(sql.exec("SELECT * FROM sumire_migration").one())
}

function checkSchema(sql: SqlStorage) {
  if (
    CURRENT_SQLITE_SCHEMA_VERSION !== 3 ||
    sql.exec("SELECT version FROM durable_schema WHERE singleton=1").one().version !== 3 ||
    !sql.exec("SELECT 1 FROM durable_metadata WHERE singleton=1").toArray().length
  )
    throw new Error("Missing or incompatible chat storage")
  for (const [table] of tables) sql.exec(`SELECT * FROM ${table} LIMIT 0`)
}

export function isMigrated(storage: DurableObjectStorage): boolean {
  if (!status(storage.sql)?.seal) return false
  checkSchema(storage.sql)
  return true
}

function reserve(sql: SqlStorage, request: z.infer<typeof command>) {
  if (
    request.op !== "begin" ||
    sql
      .exec(`SELECT name FROM sqlite_schema
      WHERE name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' LIMIT 1`)
      .toArray().length
  )
    throw new Error("Missing chat migration receipt or nonempty destination")
  sql.exec(`CREATE TABLE sumire_migration (version INTEGER PRIMARY KEY CHECK(version=1),
    id TEXT NOT NULL, source TEXT, session TEXT, seal TEXT, next INTEGER NOT NULL) STRICT`)
  sql.exec(
    "INSERT INTO sumire_migration VALUES(1, ?, ?, ?, NULL, 0)",
    request.id,
    request.source,
    request.session,
  )
  sql.exec("CREATE TABLE sumire_fragments (seq INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT")
}

function insert(storage: DurableObjectStorage, line: string) {
  const row: unknown = JSON.parse(line)
  if (!Array.isArray(row) || !Number.isSafeInteger(row[0])) throw new Error("Invalid migration row")
  const [ordinal, ...values] = row
  const table = tables[ordinal]
  if (
    !table ||
    values.length !== table[1] ||
    values.some((cell) => cell !== null && typeof cell !== "string" && !Number.isSafeInteger(cell))
  )
    throw new Error("Invalid migration values")
  largeRows(storage).sql.exec(
    `INSERT INTO ${table[0]} VALUES (${values.map(() => "?").join(",")})`,
    ...values,
  )
}

function packet(storage: DurableObjectStorage, index: number, body: string, last: boolean) {
  const { sql } = storage
  const count = Number(sql.exec("SELECT count(*) AS n FROM sumire_fragments").one().n)
  if (count >= maxPackets || (!last && count === maxPackets - 1))
    throw new Error("Too many migration fragments")
  if (Buffer.byteLength(body, "base64") > packetBytes) throw new Error("Oversized migration packet")
  if (!last) {
    sql.exec("INSERT INTO sumire_fragments VALUES (?, ?)", index, body)
  } else {
    // Decode each piece directly into one bounded buffer. A UTF-8 code point
    // can cross a packet boundary, so decode text only after reassembly.
    const bytes = Buffer.alloc((count + 1) * packetBytes)
    let offset = 0
    for (const [piece] of sql
      .exec("SELECT body FROM sumire_fragments ORDER BY seq")
      .raw<[string]>())
      offset += bytes.write(piece, offset, "base64")
    offset += bytes.write(body, offset, "base64")
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      bytes.subarray(0, offset),
    )
    if (!text.endsWith("\n")) throw new Error("Incomplete migration row")
    // Pi creates one allocation counter. Replace it only in the transaction
    // that inserts the first batch, with the backup's original counter.
    if (index === count) sql.exec("DELETE FROM durable_metadata WHERE singleton=1")
    const batch = text.slice(0, -1)
    if (count) {
      // Only one oversized row may span packets.
      insert(storage, batch)
      sql.exec("DELETE FROM sumire_fragments")
    } else {
      for (const line of batch.split("\n")) insert(storage, line)
    }
  }
  sql.exec("UPDATE sumire_migration SET next=next+1")
}

function verifyCopy(storage: DurableObjectStorage, source: string) {
  const hash = createHash("sha256")
  const { sql } = largeRows(storage)
  for (const [index, [table]] of tables.entries()) {
    const rows = sql.exec(`SELECT * FROM ${table} ORDER BY 1, 2`)
    for (let row = rows.next(); !row.done; row = rows.next())
      hash.update(`${JSON.stringify([index, ...Object.values(row.value)])}\n`)
  }
  if (hash.digest("hex") !== source) throw new Error("Chat migration integrity mismatch")
}

async function reopen(storage: DurableObjectStorage, session: string | null) {
  const pi = await openDurableObjectSqliteStorage(largeRows(storage))
  try {
    const doc = await pi.findDocument(
      { kind: "sumire.session", scope: { kind: "session" } },
      "current",
      context,
    )
    if (!session && !doc) return { trustKey: "", pending: [] }
    const saved = doc && (await pi.document(doc.id, "current", context))
    if (saved?.version !== 2) throw new Error("Missing or incompatible session")
    const value = z
      .object({
        sessionId: session ? z.literal(session) : z.string().min(1),
        trustKey: z.string(),
        activeConversation: z.int().positive(),
        mainConversation: z.int().positive(),
      })
      .parse(saved.value)
    for (const id of [value.mainConversation, value.activeConversation]) {
      if (!storage.sql.exec("SELECT id FROM conversations WHERE id=?", id).toArray().length)
        throw new Error("Missing retained conversation")
    }
    const outbox = await pi.findDocument(
      { kind: "sumire.outbox", scope: { kind: "session" } },
      "current",
      context,
    )
    const current = outbox && (await pi.document(outbox.id, "current", context))
    if (outbox && current?.version !== 1) throw new Error("Incompatible outbox")
    const { pending } = z
      .object({ pending: z.array(recoveryItem) })
      .parse(current?.value ?? { pending: [] })
    const live = largeRows(storage).sql.exec(
      "SELECT record FROM submissions WHERE status IN ('queued','placed')",
    )
    for (let item = live.next(); !item.done; item = live.next()) {
      const submission = JSON.parse(String(item.value.record))
      if (submission.type === "input") pending.push(recoveryItem.parse(submission))
    }
    return { trustKey: value.trustKey, pending }
  } finally {
    await pi.close(context)
  }
}

/** Called only under the chat's exclusive migration/open gate. The reservation
 * precedes Pi's transactional schema creation so a crash there is resumable. */
export async function migrateChat(storage: DurableObjectStorage, data: unknown): Promise<unknown> {
  const request = command.parse(data)
  if ((request.source === null) !== (request.session === null))
    throw new Error("Invalid migration source")
  const { sql } = storage
  const state = storage.transactionSync(() => {
    const current = status(sql)
    if (current) return current
    reserve(sql, request)
    return progress.parse(sql.exec("SELECT * FROM sumire_migration").one())
  })
  if (
    request.id !== state.id ||
    request.source !== state.source ||
    request.session !== state.session
  )
    throw new Error("Chat migration identity conflict")
  if (request.op === "verify" || state.seal) {
    if (request.op !== "begin" && (request.op !== "verify" || request.seal !== state.seal))
      throw new Error("Chat migration seal conflict")
    checkSchema(sql)
    return { ...state, recovery: await reopen(storage, state.session) }
  }
  if (request.op === "begin") {
    // A successful Pi schema commit survives a lost begin reply. Never run
    // migrations on any existing schema, even when the cursor is still zero.
    if (
      !state.next &&
      !sql.exec("SELECT name FROM sqlite_schema WHERE name='durable_schema'").toArray().length
    )
      await reopen(storage, null)
    checkSchema(sql)
    return state
  }
  if (state.next !== request.index) throw new Error("Out-of-order migration packet")
  if (request.op === "packet") {
    if (!state.source) throw new Error("Unexpected chat migration data")
    return storage.transactionSync(() => {
      packet(storage, request.index, request.body, request.last)
      return { ...state, next: state.next + 1 }
    })
  }
  if (sql.exec("SELECT 1 FROM sumire_fragments LIMIT 1").toArray().length)
    throw new Error("Incomplete chat migration")
  checkSchema(sql)
  const recovery = await reopen(storage, state.session)
  if (sql.exec("PRAGMA quick_check").one().quick_check !== "ok")
    throw new Error("Destination SQLite integrity check failed")
  if (state.source) verifyCopy(storage, state.source)
  const seal = randomUUID()
  sql
    .exec(
      "UPDATE sumire_migration SET seal=? WHERE id=? AND next=? AND seal IS NULL RETURNING seal",
      seal,
      state.id,
      state.next,
    )
    .one()
  return { ...state, seal, recovery }
}
