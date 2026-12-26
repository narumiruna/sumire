import { createHash, randomBytes } from "node:crypto"
import { chmodSync, mkdirSync } from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import {
  type ThreeSceneAdminRow,
  type ThreeSceneListQuery,
  type ThreeScenePatch,
  type ThreeSceneSpec,
  type ThreeSceneStatus,
  threeSceneIdSchema,
  threeSceneListQuerySchema,
  threeScenePatchSchema,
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
type SceneDataRow = { spec: string; revision: number; scene_id: string | null }
type SceneRow = SummaryRow & SceneDataRow & { message_id: number | null }
type OwnerKey = [userId: number, chatId: number, topicId: number]
type SceneOperation = "create" | "update" | "unpublish"
type Receipt = { key: string; operation: SceneOperation; request: string }

export const SCENE_CREATOR_LIMIT = 50
const sceneLimit = 2000
const pageSize = 25
const starter: ThreeSceneSpec = {
  title: "3D Canvas",
  description: "",
  camera: { position: [4, 3, 6], target: [0, 0, 0] },
  background: "#fafbfc",
  objects: [],
  light: { ambient: 1, directional: 2, position: [5, 9, 4] },
}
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
function sceneSpec(row: SceneDataRow): ThreeSceneSpec {
  // Live revision 1 is always host-created. Keep legacy starter objects out of the first patch.
  const unedited = row.scene_id !== null && row.revision === 1
  return threeSceneSpecSchema.parse(unedited ? starter : JSON.parse(row.spec))
}
function record(row: SceneRow): SceneRecord {
  return {
    id: row.id,
    spec: sceneSpec(row),
    revision: row.revision,
    status: row.status,
  }
}
// Only merge strict, parsed fields at one level. No paths or recursive assignments.
function replaceFields(base: object, fields: object) {
  return Object.fromEntries(
    Object.entries({ ...base, ...fields }).filter(([, value]) => value !== null),
  )
}
function applyPatch(spec: ThreeSceneSpec, patch: ThreeScenePatch): ThreeSceneSpec {
  const { editObjects = [], removeObjects = [], addObjects = [], ...fields } = patch
  const edits = new Map(editObjects.map(({ index, set }) => [index, set]))
  const removed = new Set(removeObjects)
  if ([...edits.keys(), ...removed].some((index) => index >= spec.objects.length))
    throw new SceneStoreError("invalid", "Object index is outside the scene")
  const objects = []
  for (const [index, item] of spec.objects.entries()) {
    if (removed.has(index)) continue
    const set = edits.get(index)
    objects.push(set ? replaceFields(item, set) : item)
  }
  objects.push(...addObjects)
  return validate(
    threeSceneSpecSchema,
    { ...replaceFields(spec, fields), objects },
    "Invalid scene after patch",
  )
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
        if (version > 2) throw new Error("Scene database schema is newer than this application")
        if (version === 2) return
        if (version === 0)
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
          `)
        // NULL is unclaimed; zero reserves the send until a positive Telegram ID is bound.
        this.db.exec(`
          CREATE TABLE live_canvases (
            scene_id TEXT PRIMARY KEY REFERENCES scenes(id),
            message_id INTEGER CHECK(message_id >= 0)
          ) STRICT;
          CREATE INDEX canvas_message ON live_canvases(message_id);
          PRAGMA user_version = 2;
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
      .prepare(`SELECT scenes.*, scene_id, message_id FROM scenes LEFT JOIN live_canvases ON id=scene_id
        WHERE id=? AND user_id=? AND chat_id=? AND topic_id=?`)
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
    return this.insert(owner, spec, invocationKey, false)
  }

  openCanvas(owner: SceneOwner, invocationKey: string): SceneRecord {
    return this.insert(owner, starter, invocationKey, true)
  }

  private insert(
    owner: SceneOwner,
    spec: unknown,
    invocationKey: string,
    live: boolean,
  ): SceneRecord {
    const key = ownerKey(owner)
    const value = validate(threeSceneSpecSchema, spec, "Invalid scene payload")
    const payload = JSON.stringify(value)
    // A change to the starter in a future version must not invalidate a canvas receipt.
    const receipt = invocation(invocationKey, "create", live ? "canvas" : payload)
    return this.transaction(() => {
      const previous = this.replay(key, receipt)
      if (previous) return previous
      if (!live) {
        const creatorCount = this.db
          .prepare("SELECT COUNT(*) AS count FROM scenes WHERE user_id=?")
          .get(owner.userId) as { count: number }
        const totalCount = this.db.prepare("SELECT COUNT(*) AS count FROM scenes").get() as {
          count: number
        }
        if (creatorCount.count >= SCENE_CREATOR_LIMIT || totalCount.count >= sceneLimit)
          throw new SceneStoreError("quota", "Scene publication limit reached")
      }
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
      if (live) this.db.prepare("INSERT INTO live_canvases (scene_id) VALUES (?)").run(id)
      this.remember(key, receipt, id)
      return { id, spec: value, revision: 1, status: "published" }
    })
  }

  canvasDelivery(owner: SceneOwner, id: string): number | "sending" | undefined {
    const row = this.db
      .prepare(`SELECT message_id FROM live_canvases JOIN scenes ON id=scene_id
        WHERE id=? AND user_id=? AND chat_id=? AND topic_id=?`)
      .get(id, ...ownerKey(owner))
    if (row?.message_id == null) return undefined
    return row.message_id === 0 ? "sending" : Number(row.message_id)
  }

  claimCanvas(owner: SceneOwner, id: string): boolean {
    const result = this.db
      .prepare(`UPDATE live_canvases SET message_id=0 WHERE message_id IS NULL AND scene_id=(
        SELECT id FROM scenes WHERE id=? AND user_id=? AND chat_id=? AND topic_id=? AND status='published'
      )`)
      .run(id, ...ownerKey(owner))
    return result.changes === 1
  }

  bindCanvas(owner: SceneOwner, id: string, messageId: number): void {
    validate(z.int().positive(), messageId, "Invalid Telegram canvas message")
    this.transaction(() => {
      const delivery = this.canvasDelivery(owner, id)
      if (delivery === messageId) return
      if (delivery !== "sending") throw new SceneStoreError("conflict", "Canvas is not sending")
      const bound = this.db
        .prepare(`SELECT 1 FROM live_canvases JOIN scenes ON id=scene_id
          WHERE chat_id=? AND message_id=?`)
        .get(owner.chatId, messageId)
      if (bound) throw new SceneStoreError("conflict", "Canvas message is already bound")
      this.db.prepare("UPDATE live_canvases SET message_id=? WHERE scene_id=?").run(messageId, id)
    })
  }

  canvasByMessage(owner: SceneOwner, messageId: number): string | undefined {
    if (!Number.isSafeInteger(messageId) || messageId <= 0) return undefined
    const row = this.db
      .prepare(`SELECT scene_id FROM live_canvases JOIN scenes ON id=scene_id
        WHERE message_id=? AND user_id=? AND chat_id=? AND topic_id=?`)
      .get(messageId, ...ownerKey(owner))
    return row && String(row.scene_id)
  }

  /** Look up only an original Telegram canvas receipt, never a scene supplied by a caller. */
  canvasForReply(actor: SceneOwner, messageId: number): string | undefined {
    if (!Number.isSafeInteger(messageId) || messageId <= 0) return
    const [userId, chatId, topicId] = ownerKey(actor)
    const row = this.db
      .prepare(`SELECT scene_id FROM live_canvases JOIN scenes ON id=scene_id
        WHERE message_id=? AND chat_id=? AND topic_id=? AND (chat_id<0 OR user_id=?)`)
      .get(messageId, chatId, topicId, userId)
    return row && String(row.scene_id)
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
    const scene = validate(threeSceneSpecSchema, spec, "Invalid scene payload")
    return this.edit(owner, id, expectedRevision, { scene }, invocationKey)
  }

  patch(
    owner: SceneOwner,
    id: string,
    expectedRevision: number,
    input: unknown,
    invocationKey: string,
  ): SceneRecord {
    const patch = validate(threeScenePatchSchema, input, "Invalid scene patch")
    return this.edit(owner, id, expectedRevision, { patch }, invocationKey)
  }

  private edit(
    owner: SceneOwner,
    id: string,
    expectedRevision: number,
    change: { scene: ThreeSceneSpec } | { patch: ThreeScenePatch },
    invocationKey: string,
  ): SceneRecord {
    const key = ownerKey(owner)
    validate(threeSceneIdSchema, id, "Invalid scene ID")
    validate(revisionSchema, expectedRevision, "Invalid scene revision")
    // Preserve existing full-update receipts and identify a patch by its input, not its result.
    const request = JSON.stringify("scene" in change ? change.scene : change)
    const receipt = invocation(invocationKey, "update", id, expectedRevision, request)
    return this.transaction(() => {
      const row = this.requireOwned(key, id)
      if (row.scene_id !== null && (row.status !== "published" || !row.message_id))
        throw new SceneStoreError("conflict", "Canvas is withdrawn or not delivered")
      const previous = this.replay(key, receipt)
      if (previous) return previous
      if (expectedRevision !== row.revision)
        throw new SceneStoreError(
          "conflict",
          "Scene changed; read the latest revision before editing",
        )
      const value = "scene" in change ? change.scene : applyPatch(sceneSpec(row), change.patch)
      this.db
        .prepare(`UPDATE scenes SET spec=?, title=?, search_title=?, revision=revision+1,
          updated_at=? WHERE id=?`)
        .run(
          "scene" in change ? request : JSON.stringify(value),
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
    return this.readPublicData(id)?.spec
  }

  readPublicData(id: string): { spec: ThreeSceneSpec; liveRevision?: number } | undefined {
    const row = this.db
      .prepare(`SELECT spec, revision, scene_id FROM scenes LEFT JOIN live_canvases ON id=scene_id
        WHERE id=? AND status='published'`)
      .get(id) as SceneDataRow | undefined
    if (!row) return undefined
    return {
      spec: sceneSpec(row),
      ...(row.scene_id !== null && { liveRevision: row.revision }),
    }
  }

  /** Poll without reading the scene payload. The owner is for server-side project lookup only. */
  publicCanvas(id: string): { revision: number; owner: SceneOwner } | undefined {
    const row = this.db
      .prepare(`SELECT revision, user_id, chat_id, topic_id FROM scenes JOIN live_canvases ON id=scene_id
        WHERE id=? AND status='published'`)
      .get(id)
    if (!row) return undefined
    return {
      revision: Number(row.revision),
      owner: {
        userId: Number(row.user_id),
        chatId: Number(row.chat_id),
        topicId: row.topic_id === 0 ? null : Number(row.topic_id),
      },
    }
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
