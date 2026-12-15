import { Buffer } from "node:buffer"
import { createHash } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { apply } from "@earendil-works/chord/delta"
import {
  applySqliteMigrations,
  CURRENT_SQLITE_SCHEMA_VERSION,
} from "@earendil-works/pi-durable/storage/sqlite"
import { NodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node"
import { validateBotSessionState } from "../durable/state.js"

// Wire version 1: [table ordinal, ...SQLite values], ordered by primary key.
// No identifiers, schema text or host-provided SQL travel to the worker.
const tables = [
  "durable_metadata",
  "record_ids",
  "conversations",
  "entries",
  "tasks",
  "submissions",
  "documents",
  "document_revisions",
]

function schema(db: DatabaseSync) {
  return JSON.stringify(
    db
      .prepare("SELECT name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name")
      .all(),
  )
}

async function referenceSchema() {
  const reference = new DatabaseSync(":memory:")
  try {
    await applySqliteMigrations(new NodeSqliteDatabase(reference))
    return schema(reference)
  } finally {
    reference.close()
  }
}

// Do not open a Pi writer, even for inspection: its startup may run migrations.
export function readSessionDoc(
  db: DatabaseSync,
  kind: "sumire.session" | "sumire.outbox",
): unknown {
  const documents = db
    .prepare(`SELECT id FROM documents WHERE kind=? AND scope_kind='session'
    AND owner_id=0 AND family=0 AND key_value='' AND retired_at IS NULL LIMIT 2`)
    .all(kind)
  const document = documents[0]
  if (!document) return undefined
  if (documents.length !== 1 || typeof document.id !== "number")
    throw new Error(`Ambiguous ${kind}`)
  const base = db
    .prepare(`SELECT seq, version, content FROM document_revisions
    WHERE document_id=? AND kind='base' ORDER BY seq DESC LIMIT 1`)
    .get(document.id)
  const version = kind === "sumire.session" ? 2 : 1
  if (base?.version !== version || typeof base.seq !== "number")
    throw new Error(`Unsupported ${kind} document version or missing base`)
  let value: unknown = JSON.parse(String(base.content))
  const tail = db.prepare(`SELECT version, kind, content FROM document_revisions
    WHERE document_id=? AND seq>? ORDER BY seq`)
  for (const revision of tail.iterate(document.id, base.seq)) {
    if (revision.kind !== "delta" || revision.version !== version)
      throw new Error(`Incompatible ${kind} revision`)
    value = apply(value, JSON.parse(String(revision.content)))
  }
  return value
}

function checkSession(db: DatabaseSync) {
  const session = validateBotSessionState(readSessionDoc(db, "sumire.session"))
  const conversation = db.prepare("SELECT id FROM conversations WHERE id=?")
  if (!conversation.get(session.mainConversation) || !conversation.get(session.activeConversation))
    throw new Error("Missing main or active conversation")
  if (session.sessionId.length > 256) throw new Error("Invalid session identifier")
  return session.sessionId
}

function* lines(db: DatabaseSync) {
  for (const [index, table] of tables.entries()) {
    const query = db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`)
    for (const row of query.iterate()) {
      const values = Object.values(row)
      // Schema 3 stores the JSON record/content last. The worker replaces
      // large cells with a small reference, never indexed or identity columns.
      let size = 128
      for (const [column, cell] of values.entries()) {
        if (typeof cell === "string") {
          if (cell.includes("\0")) throw new Error("Unsupported SQLite text")
          const bytes = Buffer.byteLength(cell)
          if (index >= 2 && column === values.length - 1 && bytes > 1024 * 1024) {
            if (bytes > 48 * 1024 * 1024)
              throw new Error(`Pi JSON exceeds large record limit in ${table}`)
            size += 128
          } else size += bytes
        } else if (cell !== null && !Number.isSafeInteger(cell)) {
          throw new Error("Unsupported SQLite value")
        }
      }
      if (size > 2_000_000) throw new Error(`Row exceeds workerd limit in ${table}`)
      const line = `${JSON.stringify([index, ...values])}\n`
      if (Buffer.byteLength(line) > 50 * 1024 * 1024)
        throw new Error("Encoded row exceeds fragment limit")
      yield line
    }
  }
}

export async function preflight(db: DatabaseSync) {
  db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN")
  if (
    CURRENT_SQLITE_SCHEMA_VERSION !== 3 ||
    schema(db) !== (await referenceSchema()) ||
    db.prepare("SELECT version FROM durable_schema WHERE singleton=1").get()?.version !== 3
  )
    throw new Error("Incompatible Pi SQLite schema or version")
  if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok")
    throw new Error("Pi SQLite integrity check failed")
  const metadata = db
    .prepare(`SELECT next_id, next_seq, (SELECT max(id) FROM record_ids) AS max_id,
      max(coalesce((SELECT max(commit_seq) FROM entries),0),
          coalesce((SELECT max(seq) FROM document_revisions),0)) AS max_seq
      FROM durable_metadata WHERE singleton=1`)
    .get()
  if (
    !metadata ||
    !Number.isSafeInteger(Number(metadata.next_id)) ||
    Number(metadata.next_id) <= Number(metadata.max_id) ||
    Number(metadata.next_seq) <= Number(metadata.max_seq)
  )
    throw new Error("Invalid Pi SQLite metadata")
  if (
    db
      .prepare(`SELECT 1 FROM documents d JOIN document_revisions r ON r.document_id=d.id
      WHERE d.kind GLOB 'sumire.*' AND r.seq=(SELECT max(seq) FROM document_revisions WHERE document_id=d.id)
      AND r.version != CASE d.kind WHEN 'sumire.session' THEN 2 ELSE 1 END LIMIT 1`)
      .get()
  )
    throw new Error("Unsupported Sumire document version")
  const session = checkSession(db)
  const hash = createHash("sha256")
  for (const line of lines(db)) hash.update(line)
  return { source: hash.digest("hex"), session }
}

// Each packet stays below 256 KiB after base64 + the RPC envelope. Split
// oversized records as bytes; UTF-8 decoding happens only after reassembly.
export function* packets(db: DatabaseSync) {
  const limit = 128 * 1024
  let batch = ""
  let bytes = 0
  for (const line of lines(db)) {
    const length = Buffer.byteLength(line)
    if (batch && bytes + length > limit) {
      yield { body: Buffer.from(batch).toString("base64"), last: true }
      batch = ""
      bytes = 0
    }
    if (length > limit) {
      const data = Buffer.from(line)
      for (let offset = 0; offset < data.length; offset += limit) {
        yield {
          body: data.subarray(offset, offset + limit).toString("base64"),
          last: offset + limit >= data.length,
        }
      }
    } else {
      batch += line
      bytes += length
    }
  }
  if (batch) yield { body: Buffer.from(batch).toString("base64"), last: true }
}
