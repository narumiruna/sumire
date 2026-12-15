import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import { createModels } from "@earendil-works/pi-ai/models"
import { createRegistry, Harness } from "@earendil-works/pi-durable"
import { CodemodeStoreDoc } from "@earendil-works/pi-durable/codemode"
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { largeRows } from "../../agent-worker/src/large-rows.js"
import { isMigrated, migrateChat as receive } from "../../agent-worker/src/migration.js"
import { migrateChat } from "../src/agent/bridge/migration.js"
import { readSessionDoc } from "../src/agent/bridge/migration-source.js"
import { BotSessionDoc, OutboxDoc } from "../src/agent/durable/state.js"
import { createSource } from "./workerd-migration-fixture.js"

let directory: string
let file: string
let marker: string
let target: string
const connections = new Set<DatabaseSync>()

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "sumire-migration-"))
  file = join(directory, "session.sqlite")
  marker = join(directory, "agent-state.json")
  target = join(directory, "target.sqlite")
})

afterEach(async () => {
  for (const db of connections) db.close()
  connections.clear()
  await rm(directory, { recursive: true, force: true })
})

// Use real SQLite transactions for deterministic fault injection. The separate
// migration-smoke.mjs runs the same fixture on workerd's native SQL adapter.
function destination(path = target) {
  const db = new DatabaseSync(path)
  connections.add(db)
  const storage = {
    sql: {
      exec(query: string, ...bindings: SQLInputValue[]) {
        const rows = db.prepare(query).all(...bindings)
        const iterator = rows.values()
        return {
          one() {
            assert.equal(rows.length, 1)
            return rows[0]
          },
          next: () => iterator.next(),
          toArray: () => rows,
          raw: () => rows.map((row) => Object.values(row)),
        }
      },
    },
    transactionSync<T>(callback: () => T) {
      db.exec("BEGIN")
      try {
        const result = callback()
        db.exec("COMMIT")
        return result
      } catch (error) {
        db.exec("ROLLBACK")
        throw error
      }
    },
    async transaction<T>(callback: () => Promise<T>) {
      db.exec("BEGIN")
      try {
        const result = await callback()
        db.exec("COMMIT")
        return result
      } catch (error) {
        db.exec("ROLLBACK")
        throw error
      }
    },
  } as unknown as Parameters<typeof receive>[0]
  return {
    db,
    storage,
    ready: () => isMigrated(storage),
    call: vi.fn((data: unknown) => receive(storage, data)),
    close() {
      connections.delete(db)
      db.close()
    },
  }
}

it("resumes a split UTF-8 row, survives a lost final ACK, and reopens the same branch, tool and outbox", async () => {
  const before = await createSource(file, "中文🌸".repeat(450000))
  const bytes = await readFile(file)
  const first = destination()
  await expect(
    migrateChat(
      file,
      async (data) => {
        expect(Buffer.byteLength(JSON.stringify(data))).toBeLessThan(256 * 1024)
        const result = await first.call(data)
        if ((data as { last?: boolean }).last === false) throw new Error("lost fragment ACK")
        return result
      },
      marker,
    ),
  ).rejects.toThrow("lost fragment ACK")
  expect(first.ready()).toBe(false)
  const next = first.db.prepare("SELECT next FROM sumire_migration").get()?.next
  expect(next).toBeGreaterThan(1)
  first.close()

  const resumed = destination()
  await expect(
    migrateChat(
      file,
      async (data) => {
        const result = await resumed.call(data)
        if ((data as { op: string }).op === "finish") throw new Error("lost commit ACK")
        return result
      },
      marker,
    ),
  ).rejects.toThrow("lost commit ACK")
  expect(resumed.call.mock.calls[1]?.[0]).toMatchObject({ op: "packet", index: next })
  expect(resumed.ready()).toBe(true)
  await migrateChat(file, resumed.call, marker)
  expect(resumed.call.mock.lastCall?.[0]).toMatchObject({ op: "begin" })
  expect(bytes.equals(await readFile(file))).toBe(true)

  const storage = await openDurableObjectSqliteStorage(largeRows(resumed.storage))
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    context,
  )
  try {
    const branch = await harness.conversation(before.branch, context)
    assert(branch && before.task)
    expect((await harness.inspect(context)).scheduling).toBe("paused")
    expect(await branch.entries({ order: "ascending" }, 100, undefined, context)).toEqual(
      before.entries,
    )
    expect(await harness.snapshot(BotSessionDoc, context)).toEqual(before.session)
    expect(await harness.snapshot(OutboxDoc, context)).toEqual(before.outbox)
    expect(await harness.snapshot(CodemodeStoreDoc, before.branch, context)).toEqual(before.store)
    expect(await storage.task(before.task.id, context)).toEqual(before.task)
    expect(await storage.submission(before.submission.id, context)).toEqual(before.submission)
    await branch.commit(async (tx) => {
      ;(await tx.doc(OutboxDoc)).pending = []
    }, context)
  } finally {
    await harness.close(context)
  }
  resumed.close()
  const reboot = destination()
  const after = await readFile(target)
  await migrateChat(file, reboot.call, marker)
  expect(reboot.call).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ op: "verify" }))
  expect(after.equals(await readFile(target))).toBe(true)
})

it("reclaims replaced task and document chunks atomically, including small Pi upserts", async () => {
  const { task } = await createSource(file, "small")
  assert(task)
  const worker = destination()
  await migrateChat(file, worker.call, marker)
  const storage = await openDurableObjectSqliteStorage(largeRows(worker.storage))
  try {
    const doc = await storage.findDocument(
      { kind: "sumire.outbox", scope: { kind: "session" } },
      "current",
      context,
    )
    assert(doc)
    const write = async (data: string) => {
      const result = await storage.commit(
        [
          [
            { type: "task", value: { ...task, input: data } },
            {
              type: "document.change",
              id: doc.id,
              content: { kind: "base", version: 1, value: { data } },
            },
          ],
        ],
        () => {},
        context,
      )
      expect(result.kind).toBe("stored")
    }
    const large = "🌸".repeat(400000)
    await write(large)
    const owners = () =>
      worker.db.prepare("SELECT count(DISTINCT marker) AS n FROM sumire_chunks").get()?.n
    expect(owners()).toBe(2)
    worker.db.exec(`CREATE TRIGGER fail_write BEFORE INSERT ON document_revisions
      BEGIN SELECT RAISE(ABORT, 'injected failure'); END`)
    await expect(write(`${large}new`)).rejects.toThrow("injected failure")
    worker.db.exec("DROP TRIGGER fail_write")
    expect(owners()).toBe(2)
    expect((await storage.task(task.id, context))?.input).toBe(large)
    expect((await storage.document(doc.id, "current", context))?.value).toEqual({ data: large })
    await write(`${large}new`)
    expect(owners()).toBe(2)
    await write("small")
    expect(owners()).toBe(0)
    expect((await storage.task(task.id, context))?.input).toBe("small")
  } finally {
    await storage.close(context)
  }
})

it("escapes even a literal marker in the SQLite source and never recursively resolves user data", async () => {
  const { checkpoint } = await createSource(file, "small")
  const source = new DatabaseSync(file)
  const literal = ` "sumire:large:00000000-0000-4000-8000-000000000000:${"0".repeat(64)}"`
  source.prepare("UPDATE entries SET record=? WHERE id=?").run(literal, checkpoint)
  source.close()
  const worker = destination()
  await migrateChat(file, worker.call, marker)
  const { sql } = largeRows(worker.storage)
  expect(sql.exec("SELECT record FROM entries WHERE id=?", checkpoint).next().value?.record).toBe(
    literal,
  )
})

it("rejects oversized JSON before writing any chunks", async () => {
  const worker = destination()
  await migrateChat(undefined, worker.call, marker)
  const { sql } = largeRows(worker.storage)
  const record = `"${"x".repeat(48 * 1024 * 1024)}"`
  expect(() =>
    sql.exec("INSERT INTO entries VALUES (?, ?, ?, ?, ?)", 2, 1, null, 1, record),
  ).toThrow("large record limit")
  expect(
    worker.db.prepare("SELECT name FROM sqlite_schema WHERE name='sumire_chunks'").get(),
  ).toBeUndefined()
})

it("refuses to seal a migration with corrupt out-of-line data", async () => {
  await createSource(file, "x".repeat(2 * 1024 * 1024))
  const worker = destination()
  await expect(
    migrateChat(
      file,
      async (data) => {
        if ((data as { op: string }).op === "finish")
          worker.db.exec("UPDATE sumire_chunks SET body='corrupt' WHERE seq=1")
        return worker.call(data)
      },
      marker,
    ),
  ).rejects.toThrow("Pi record integrity mismatch")
  expect(worker.ready()).toBe(false)
})

it("reads committed WAL content and current authorization documents without checkpointing the backup", async () => {
  const before = await createSource(file, "small")
  const source = new DatabaseSync(file)
  connections.add(source)
  source.exec("PRAGMA wal_autocheckpoint=0; UPDATE durable_metadata SET next_seq=500")
  const wal = await readFile(`${file}-wal`)
  expect(readSessionDoc(source, "sumire.session")).toEqual(before.session)
  expect(readSessionDoc(source, "sumire.outbox")).toEqual(before.outbox)
  const worker = destination()
  await migrateChat(file, worker.call, marker)
  expect(worker.db.prepare("SELECT next_seq FROM durable_metadata").get()?.next_seq).toBe(500)
  expect(wal.equals(await readFile(`${file}-wal`))).toBe(true)
})

it("refuses to upgrade or replace a conflicting destination after a lost begin ACK", async () => {
  const worker = destination()
  await expect(
    migrateChat(
      undefined,
      async (data) => {
        await worker.call(data)
        throw new Error("lost begin ACK")
      },
      marker,
    ),
  ).rejects.toThrow("lost begin ACK")
  worker.db.exec("UPDATE durable_schema SET version=2")
  await expect(migrateChat(undefined, worker.call, marker)).rejects.toThrow(
    "incompatible chat storage",
  )
  expect(worker.db.prepare("SELECT version FROM durable_schema").get()?.version).toBe(2)
  expect(worker.ready()).toBe(false)
})

it("binds even a new chat to one volume and refuses to reinitialize it after either marker disappears", async () => {
  const original = destination()
  await migrateChat(undefined, original.call, marker)
  expect(original.ready()).toBe(true)
  const lost = destination(":memory:")
  await expect(migrateChat(undefined, lost.call, marker)).rejects.toThrow(
    "Missing chat migration receipt",
  )
  expect(lost.ready()).toBe(false)
  await rm(marker)
  await expect(migrateChat(undefined, original.call, marker)).rejects.toThrow("identity conflict")
  expect(original.ready()).toBe(true)
  original.db.exec("DROP TABLE sumire_migration")
  await expect(migrateChat(undefined, original.call, marker)).rejects.toThrow(
    "nonempty destination",
  )
})

it("fails closed on changed content, invalid packet order, extra SQL or a damaged import", async () => {
  await createSource(file, "small")
  const worker = destination()
  await expect(
    migrateChat(
      file,
      async (data) => {
        const command = data as { op: string }
        if (command.op === "packet") {
          await expect(worker.call({ ...command, index: 3 })).rejects.toThrow("Out-of-order")
          await expect(worker.call({ ...command, sql: "DROP TABLE entries" })).rejects.toThrow()
          const body = Buffer.from('["entries; DROP TABLE entries",1]\n').toString("base64")
          await expect(worker.call({ ...command, body })).rejects.toThrow("Invalid migration row")
        }
        if (command.op === "finish") worker.db.exec("DELETE FROM tasks")
        return worker.call(data)
      },
      marker,
    ),
  ).rejects.toThrow("integrity mismatch")
  expect(worker.ready()).toBe(false)
  const source = new DatabaseSync(file)
  source.exec("UPDATE durable_metadata SET next_seq=next_seq+1")
  source.close()
  await expect(migrateChat(file, worker.call, marker)).rejects.toThrow("source changed")
})

it.each([
  ["UPDATE durable_schema SET version=4", /schema or version/],
  ["UPDATE durable_metadata SET next_id='2'", /metadata/],
  ["UPDATE document_revisions SET version=3", /document version/],
  ["DELETE FROM conversations WHERE id=1", /Missing main/],
  ["CREATE TABLE unrelated (id INTEGER)", /schema or version/],
  ["UPDATE tasks SET kind=printf('%2000000s', '')", /workerd limit/],
] as const)(
  "rejects incompatible backups before contacting the worker: %s",
  async (sql, reason) => {
    await createSource(file, "small")
    const source = new DatabaseSync(file)
    source.exec(sql)
    source.close()
    const call = vi.fn()
    await expect(migrateChat(file, call, marker)).rejects.toThrow(reason)
    expect(call).not.toHaveBeenCalled()
  },
)
