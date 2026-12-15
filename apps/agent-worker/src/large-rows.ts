import { Buffer } from "node:buffer"
import { createHash, randomUUID } from "node:crypto"
import type { DurableObjectStorage, SqlStorage, SqlStorageValue } from "@cloudflare/workers-types"
import type { DurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare"

// Migration wire v1 ordinals, widths and final JSON columns in Pi SQLite schema 3.
export const tables = [
  ["durable_metadata", 3, null],
  ["record_ids", 2, null],
  ["conversations", 4, "record"],
  ["entries", 5, "record"],
  ["tasks", 7, "record"],
  ["submissions", 5, "record"],
  ["documents", 9, "record"],
  ["document_revisions", 5, "content"],
] as const

const maxBytes = 48 * 1024 * 1024
const chunkCharacters = 256 * 1024
const maxChunks = Math.ceil(maxBytes / (chunkCharacters - 1))
// Valid JSON for Pi's CHECK constraint, but the leading space cannot occur in
// JSON.stringify output (including user strings). Escape even a literal match
// in an imported SQLite cell by storing it out of line. Decode only once.
const prefix = ' "sumire:large:'

function store(sql: SqlStorage, table: (typeof tables)[number], value: string) {
  const size = Buffer.byteLength(value)
  if (size <= 1024 * 1024 && !value.startsWith(prefix)) return value
  if (size > maxBytes) throw new Error("Pi JSON exceeds large record limit")
  const [name, , column] = table
  // Run inside the caller's transaction. Each write owns a fresh set of chunks;
  // triggers also cover Pi's small json_each upserts and revision pruning.
  sql.exec(`CREATE TABLE IF NOT EXISTS sumire_chunks (
    marker TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(marker,seq)
  ) STRICT`)
  for (const event of ["UPDATE", "DELETE"]) {
    sql.exec(`CREATE TRIGGER IF NOT EXISTS sumire_${name}_${event} AFTER ${event} ON ${name}
      WHEN substr(OLD.${column},1,1)=' ' ${event === "UPDATE" ? `AND OLD.${column} != NEW.${column}` : ""}
      BEGIN DELETE FROM sumire_chunks WHERE marker=OLD.${column}; END`)
  }
  const digest = createHash("sha256").update(value).digest("hex")
  const marker = `${prefix}${randomUUID()}:${digest}"`
  let seq = 0
  for (let start = 0; start < value.length; ) {
    let end = start + chunkCharacters
    // SQLite accepts UTF-8, so never split a surrogate pair between bindings.
    const last = value.charCodeAt(end - 1)
    if (last >= 0xd800 && last <= 0xdbff) end--
    sql.exec("INSERT INTO sumire_chunks VALUES (?, ?, ?)", marker, seq++, value.slice(start, end))
    start = end
  }
  return marker
}

function expand(sql: SqlStorage, row: Record<string, SqlStorageValue>) {
  for (const key of ["record", "content"]) {
    const marker = row[key]
    if (typeof marker !== "string" || !marker.startsWith(prefix)) continue
    const chunks = sql.exec("SELECT body FROM sumire_chunks WHERE marker=? ORDER BY seq", marker)
    const parts: string[] = []
    let bytes = 0
    for (const [body] of chunks.raw<[string]>()) {
      bytes += Buffer.byteLength(body)
      if (!body || bytes > maxBytes || parts.length >= maxChunks)
        throw new Error("Invalid Pi record chunk")
      parts.push(body)
    }
    const value = parts.join("")
    if (!bytes || !marker.endsWith(`:${createHash("sha256").update(value).digest("hex")}"`))
      throw new Error("Pi record integrity mismatch")
    row[key] = value
  }
  return row
}

// Chord keys its serial operation queue by storage identity, not by database.
const wrappers = new WeakMap<DurableObjectStorage, DurableObjectSqliteStorage>()

export function largeRows(storage: DurableObjectStorage): DurableObjectSqliteStorage {
  const existing = wrappers.get(storage)
  if (existing) return existing
  const { sql } = storage
  const wrapper: DurableObjectSqliteStorage = {
    transaction: (callback) => storage.transaction(callback),
    sql: {
      exec(query, ...bindings) {
        // Pi 1.10 binds large rows in multi-row VALUES, in schema order.
        // Small json_each inserts never carry more than 8 Ki characters per row.
        const insert = /^INSERT INTO (\w+) (?:\([\w, ]+\) )?VALUES /.exec(query)
        const table = insert && tables.find(([name]) => name === insert[1])
        if (table?.[2]) {
          const width = table[1]
          for (let i = width - 1; i < bindings.length; i += width) {
            const value = bindings[i]
            if (typeof value === "string") bindings[i] = store(sql, table, value)
          }
        }
        const cursor = sql.exec(query, ...bindings)
        return {
          next() {
            const row = cursor.next()
            return row.done ? { done: true } : { value: expand(sql, row.value) }
          },
          toArray: () => cursor.toArray().map((row) => expand(sql, row)),
        }
      },
    },
  }
  wrappers.set(storage, wrapper)
  return wrapper
}
