import { createHash, randomBytes } from "node:crypto"
import { chmodSync, mkdirSync } from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import {
  type ThreeSceneAdminRow,
  type ThreeSceneListQuery,
  type ThreeSceneSpec,
  type ThreeSceneStatus,
  threeSceneIdSchema,
  threeSceneListQuerySchema,
  threeSceneSpecSchema,
  threeSceneVisibilitySchema,
} from "@narumitw/sumire-contracts/three-scenes"
import { z } from "zod"

export interface SceneOwner {
  userId: number
  chatId: number
  topicId: number | null
}
export interface SceneRecord {
  id: string
  spec: ThreeSceneSpec
  revision: number
  status: ThreeSceneStatus
}
export type SceneSummary = Omit<ThreeSceneAdminRow, "url">
export class SceneStoreError extends Error {
  constructor(
    readonly code: "not_found" | "conflict" | "quota" | "invalid",
    message: string,
  ) {
    super(message)
  }
}

type SummaryRow = {
  id: string
  title: string
  status: ThreeSceneStatus
  visibility_revision: number
  created_at: number
  updated_at: number
}
type SceneRow = SummaryRow & { spec: string; revision: number }
type OwnerKey = [userId: number, chatId: number, topicId: number]
type SceneOperation = "create" | "update" | "unpublish"
type Receipt = { key: string; operation: SceneOperation; request: string }

export const SCENE_CREATOR_LIMIT = 50
const sceneLimit = 2000
const pageSize = 25
const ownerSchema = z.strictObject({
  userId: z.int().positive(),
  chatId: z.int().refine((id) => id !== 0),
  topicId: z.int().positive().nullable(),
})
const invocationSchema = z.string().min(1).max(512)
const revisionSchema = z.int().positive()
const cursorSchema = z.tuple([
  z.int().min(0).max(8_640_000_000_000_000),
  threeSceneIdSchema,
  z.string(),
])
const summaryColumns = "id, title, status, visibility_revision, created_at, updated_at"
const hash = (value: string) => createHash("sha256").update(value).digest("base64url")

function validate<T>(schema: z.ZodType<T>, value: unknown, message: string): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new SceneStoreError("invalid", message)
  return result.data
}
function ownerKey(owner: SceneOwner): OwnerKey {
  const { userId, chatId, topicId } = validate(ownerSchema, owner, "Invalid scene owner")
  return [userId, chatId, topicId ?? 0]
}
const invocationHash = (key: string) =>
  hash(JSON.stringify(validate(invocationSchema, key, "Invalid scene invocation key")))

function invocation(key: string, operation: SceneOperation, ...args: (number | string)[]): Receipt {
  return { key: invocationHash(key), operation, request: hash(JSON.stringify(args)) }
}
function record(row: SceneRow): SceneRecord {
  return {
    id: row.id,
    spec: threeSceneSpecSchema.parse(JSON.parse(row.spec)),
    revision: row.revision,
    status: row.status,
  }
}
function summary(row: SummaryRow): SceneSummary {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    visibilityRevision: row.visibility_revision,
  }
}
function cursorPosition(cursor: string, filter: string): [number, string] {
  const bytes = Buffer.from(cursor, "base64url")
  try {
    const parsed = cursorSchema.parse(JSON.parse(bytes.toString()))
    if (bytes.toString("base64url") === cursor && parsed[2] === filter)
      return [parsed[0], parsed[1]]
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof z.ZodError)) throw error
  }
  throw new SceneStoreError("invalid", "Invalid scene list cursor")
}

/** Stores the latest scene only; invocation receipts prevent replay without saving old scene data. */
export class SceneStore {
  private readonly db: DatabaseSync

  constructor(
    file: string,
    private readonly now: () => number = Date.now,
  ) {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(file, { timeout: 5000 })
    try {
      chmodSync(file, 0o600)
      this.transaction(() => {
        const { user_version: version } = this.db.prepare("PRAGMA user_version").get() as {
          user_version: number
        }
        if (version > 1) throw new Error("Scene database schema is newer than this application")
        if (version === 1) return
        this.db.exec(`
          CREATE TABLE scenes (
            id TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL, chat_id INTEGER NOT NULL, topic_id INTEGER NOT NULL,
            title TEXT NOT NULL, search_title TEXT NOT NULL, spec TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('published', 'unpublished')),
            revision INTEGER NOT NULL, visibility_revision INTEGER NOT NULL,
            created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
          ) STRICT;
          CREATE INDEX scene_creator ON scenes(user_id);
          CREATE INDEX scene_updated ON scenes(updated_at DESC, id DESC);
          CREATE INDEX scene_status_updated ON scenes(status, updated_at DESC, id DESC);
          CREATE TABLE scene_invocations (
            user_id INTEGER NOT NULL, chat_id INTEGER NOT NULL, topic_id INTEGER NOT NULL,
            key_hash TEXT NOT NULL, request_hash TEXT NOT NULL,
            operation TEXT NOT NULL CHECK(operation IN ('create', 'update', 'unpublish')),
            scene_id TEXT NOT NULL REFERENCES scenes(id),
            PRIMARY KEY (user_id, chat_id, topic_id, key_hash)
          ) STRICT, WITHOUT ROWID;
          PRAGMA user_version = 1;
        `)
      })
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  close(): void {
    this.db.close()
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const result = work()
      this.db.exec("COMMIT")
      return result
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
  }

  private owned(owner: OwnerKey, id: string): SceneRow | undefined {
    return this.db
      .prepare("SELECT * FROM scenes WHERE id=? AND user_id=? AND chat_id=? AND topic_id=?")
      .get(id, ...owner) as SceneRow | undefined
  }

  private requireOwned(owner: OwnerKey, id: string): SceneRow {
    const row = this.owned(owner, id)
    if (!row) throw new SceneStoreError("not_found", "Scene was not found")
    return row
  }

  private findInvocation(owner: OwnerKey, key: string) {
    return this.db
      .prepare(`SELECT request_hash, operation, scene_id FROM scene_invocations
        WHERE user_id=? AND chat_id=? AND topic_id=? AND key_hash=?`)
      .get(...owner, key) as
      | { request_hash: string; operation: SceneOperation; scene_id: string }
      | undefined
  }

  private replay(owner: OwnerKey, receipt: Receipt): SceneRecord | undefined {
    const previous = this.findInvocation(owner, receipt.key)
    if (!previous) return undefined
    if (previous.operation !== receipt.operation || previous.request_hash !== receipt.request)
      throw new SceneStoreError("conflict", "Scene invocation already has a different result")
    // Return the current record. A prior success does not restore past content or visibility.
    return record(this.requireOwned(owner, previous.scene_id))
  }

  private remember(owner: OwnerKey, receipt: Receipt, id: string) {
    this.db
      .prepare(`INSERT INTO scene_invocations (user_id, chat_id, topic_id, key_hash, request_hash, operation, scene_id)
        VALUES (?,?,?,?,?,?,?)`)
      .run(...owner, receipt.key, receipt.request, receipt.operation, id)
  }

  create(owner: SceneOwner, spec: unknown, invocationKey: string): SceneRecord {
    const key = ownerKey(owner)
    const value = validate(threeSceneSpecSchema, spec, "Invalid scene payload")
    const payload = JSON.stringify(value)
    const receipt = invocation(invocationKey, "create", payload)
    return this.transaction(() => {
      const previous = this.replay(key, receipt)
      if (previous) return previous
      const creatorCount = this.db
        .prepare("SELECT COUNT(*) AS count FROM scenes WHERE user_id=?")
        .get(owner.userId) as { count: number }
      const totalCount = this.db.prepare("SELECT COUNT(*) AS count FROM scenes").get() as {
        count: number
      }
      if (creatorCount.count >= SCENE_CREATOR_LIMIT || totalCount.count >= sceneLimit)
        throw new SceneStoreError("quota", "Scene publication limit reached")
      let id: string
      do {
        id = randomBytes(16).toString("hex")
      } while (this.db.prepare("SELECT 1 FROM scenes WHERE id=?").get(id))
      const now = this.now()
      this.db
        .prepare(`INSERT INTO scenes (id, user_id, chat_id, topic_id, title, search_title, spec,
          status, revision, visibility_revision, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,'published',1,1,?,?)`)
        .run(id, ...key, value.title, value.title.toLowerCase(), payload, now, now)
      this.remember(key, receipt, id)
      return { id, spec: value, revision: 1, status: "published" }
    })
  }

  /** Recover a publication that committed before the conversation recorded its binding. */
  readCreated(owner: SceneOwner, invocationKey: string): SceneRecord | undefined {
    const key = ownerKey(owner)
    const previous = this.findInvocation(key, invocationHash(invocationKey))
    if (previous?.operation === "create") {
      const row = this.owned(key, previous.scene_id)
      if (row) return record(row)
    }
  }

  readOwned(owner: SceneOwner, id: string): SceneRecord | undefined {
    const row = this.owned(ownerKey(owner), id)
    return row && record(row)
  }

  update(
    owner: SceneOwner,
    id: string,
    expectedRevision: number,
    spec: unknown,
    invocationKey: string,
  ): SceneRecord {
    const key = ownerKey(owner)
    validate(threeSceneIdSchema, id, "Invalid scene ID")
    validate(revisionSchema, expectedRevision, "Invalid scene revision")
    const value = validate(threeSceneSpecSchema, spec, "Invalid scene payload")
    const payload = JSON.stringify(value)
    const receipt = invocation(invocationKey, "update", id, expectedRevision, payload)
    return this.transaction(() => {
      const previous = this.replay(key, receipt)
      if (previous) return previous
      const row = this.requireOwned(key, id)
      if (expectedRevision !== row.revision)
        throw new SceneStoreError(
          "conflict",
          "Scene changed; read the latest revision before editing",
        )
      this.db
        .prepare(`UPDATE scenes SET spec=?, title=?, search_title=?, revision=revision+1,
          updated_at=? WHERE id=?`)
        .run(
          payload,
          value.title,
          value.title.toLowerCase(),
          Math.max(this.now(), row.updated_at),
          id,
        )
      this.remember(key, receipt, id)
      return { id, spec: value, revision: row.revision + 1, status: row.status }
    })
  }

  unpublish(owner: SceneOwner, id: string, invocationKey: string): SceneRecord {
    const key = ownerKey(owner)
    validate(threeSceneIdSchema, id, "Invalid scene ID")
    const receipt = invocation(invocationKey, "unpublish", id)
    return this.transaction(() => {
      const previous = this.replay(key, receipt)
      if (previous) return previous
      const row = this.requireOwned(key, id)
      const result = record(row)
      if (row.status === "published") this.changeVisibility(row, "unpublished")
      this.remember(key, receipt, id)
      return { ...result, status: "unpublished" }
    })
  }

  readPublic(id: string): ThreeSceneSpec | undefined {
    const row = this.db.prepare("SELECT spec FROM scenes WHERE id=? AND status='published'").get(id)
    return row && threeSceneSpecSchema.parse(JSON.parse(String(row.spec)))
  }

  list(input: ThreeSceneListQuery): { items: SceneSummary[]; next?: string; hasScenes: boolean } {
    const { q, status, cursor } = validate(
      threeSceneListQuerySchema,
      input,
      "Invalid scene list query",
    )
    const search = q?.toLowerCase() ?? ""
    const filter = hash(JSON.stringify([search, status ?? null]))
    const where: string[] = []
    const args: (string | number)[] = []
    if (status) {
      where.push("status=?")
      args.push(status)
    }
    if (search) {
      where.push("(instr(search_title, ?) > 0 OR instr(id, ?) > 0)")
      args.push(search, search)
    }
    if (cursor) {
      where.push("(updated_at, id) < (?, ?)")
      args.push(...cursorPosition(cursor, filter))
    }
    const rows = this.db
      .prepare(`SELECT ${summaryColumns} FROM scenes ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY updated_at DESC, id DESC LIMIT ?`)
      .all(...args, pageSize + 1) as SummaryRow[]
    const items = rows.slice(0, pageSize).map(summary)
    const last = rows.length > pageSize ? rows[pageSize - 1] : undefined
    return {
      items,
      ...(last && {
        next: Buffer.from(JSON.stringify([last.updated_at, last.id, filter])).toString("base64url"),
      }),
      hasScenes: items.length > 0 || !!this.db.prepare("SELECT 1 FROM scenes LIMIT 1").get(),
    }
  }

  setVisibility(id: string, input: unknown): { row: SceneSummary; changed: boolean } {
    validate(threeSceneIdSchema, id, "Invalid scene ID")
    const { status, expectedVisibilityRevision } = validate(
      threeSceneVisibilitySchema,
      input,
      "Invalid scene visibility request",
    )
    return this.transaction(() => {
      const row = this.db.prepare(`SELECT ${summaryColumns} FROM scenes WHERE id=?`).get(id) as
        | SummaryRow
        | undefined
      if (!row) throw new SceneStoreError("not_found", "Scene was not found")
      if (expectedVisibilityRevision !== row.visibility_revision)
        throw new SceneStoreError(
          "conflict",
          "Scene visibility changed; refresh before trying again",
        )
      const changed = row.status !== status
      return { row: summary(changed ? this.changeVisibility(row, status) : row), changed }
    })
  }

  private changeVisibility(row: SummaryRow, status: ThreeSceneStatus): SummaryRow {
    const now = Math.max(this.now(), row.updated_at)
    this.db
      .prepare(`UPDATE scenes SET status=?, visibility_revision=visibility_revision+1,
        updated_at=? WHERE id=?`)
      .run(status, now, row.id)
    return { ...row, status, visibility_revision: row.visibility_revision + 1, updated_at: now }
  }
}
