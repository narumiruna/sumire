import { createHash, randomBytes } from "node:crypto"
import { chmodSync, mkdirSync } from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { AuditEntry, Chat, Snapshot } from "@narumitw/sumire-contracts"
import { initializeIssueStorage } from "@narumitw/sumire-issues/store"
import {
  initialPolicy,
  isChatAllowed,
  POLICY_MAX_NAMES,
  policySchema,
  validateReferences,
} from "@narumitw/sumire-policy"
import { initializeRuntimeConfigStorage } from "@narumitw/sumire-runtime-config"
import { z } from "zod"
import { initializeScheduleStorage } from "../schedules/schema.js"
import {
  openCanvasToolName,
  threeProjectToolName,
  unpublishSceneToolName,
} from "../three-projects/types.js"
import type { AuditFilters } from "./audit-query.js"
import type { ChatFilters } from "./chat-query.js"
import { migrateSharedPolicy } from "./shared-policy-migration.js"

export class AdminError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
export const sessionMaxAgeMs = 30 * 24 * 3600_000
const sessionIdleTimeoutMs = 7 * 24 * 3600_000
export const digest = (value: string) => createHash("sha256").update(value).digest("hex")
export const token = () => randomBytes(32).toString("base64url")
export type { Snapshot } from "@narumitw/sumire-contracts"

/** One process owns this database. Secrets are never stored in audit values. */
export class AdminStore {
  readonly db: DatabaseSync
  #policyChange = new AbortController()

  /** Cancel work outside Pi as soon as its policy is superseded. */
  get policySignal(): AbortSignal {
    return this.#policyChange.signal
  }

  constructor(
    readonly file: string,
    readonly adminId: number,
  ) {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    chmodSync(path.dirname(file), 0o700)
    this.db = new DatabaseSync(file)
    chmodSync(file, 0o600)
    const version = this.db.prepare("PRAGMA user_version").get() as { user_version: number }
    if (version.user_version > 6) {
      this.db.close()
      throw new Error("Admin database schema is newer than this application")
    }
    this.db.exec("PRAGMA journal_mode = DELETE; PRAGMA foreign_keys = ON; BEGIN IMMEDIATE")
    try {
      // Preserve the JavaScript case folding used by the directory before server search.
      this.db.function("chat_lower", { deterministic: true }, (value) =>
        typeof value === "string" ? value.toLowerCase() : "",
      )
      this.db.exec(`
      CREATE TABLE IF NOT EXISTS known_tools (name TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS coding_backend (
        id INTEGER PRIMARY KEY CHECK(id=1), active TEXT NOT NULL, inactive_tools TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deferred_coding_tools (name TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS known_skills (name TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS imports (name TEXT PRIMARY KEY, report TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, applied INTEGER NOT NULL, status TEXT NOT NULL, policy TEXT NOT NULL, epoch INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, actor TEXT NOT NULL, time INTEGER NOT NULL, operation TEXT NOT NULL, revision INTEGER NOT NULL, outcome TEXT NOT NULL, target TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chats (id INTEGER PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS telegram_transport (
        bot_id INTEGER PRIMARY KEY, mode TEXT NOT NULL CHECK(mode IN ('polling','webhook'))
      );
      CREATE TABLE IF NOT EXISTS telegram_updates (
        id INTEGER PRIMARY KEY, bot_id INTEGER NOT NULL, update_id INTEGER NOT NULL,
        received INTEGER NOT NULL, payload TEXT, UNIQUE(bot_id, update_id)
      );
      CREATE INDEX IF NOT EXISTS telegram_pending ON telegram_updates(bot_id, id) WHERE payload IS NOT NULL;
      CREATE INDEX IF NOT EXISTS telegram_receipts ON telegram_updates(received) WHERE payload IS NULL;
      CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, actor TEXT NOT NULL, created INTEGER NOT NULL, touched INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS passkeys (actor TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, public_key BLOB NOT NULL, counter INTEGER NOT NULL, user_handle TEXT NOT NULL, device_type TEXT NOT NULL, backed_up INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS passkey_setup (actor TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, origin TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS passkey_challenges (hash TEXT PRIMARY KEY, actor TEXT NOT NULL, kind TEXT NOT NULL, challenge TEXT NOT NULL, setup_hash TEXT NOT NULL, user_handle TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS chat_access_requests (hash TEXT PRIMARY KEY, chat_id INTEGER NOT NULL UNIQUE, type TEXT NOT NULL, name TEXT NOT NULL, origin TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS access_reviews (fingerprint TEXT PRIMARY KEY, revision INTEGER NOT NULL, actor TEXT NOT NULL, reviewed INTEGER NOT NULL, decisions TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS issues_oauth_clients (
        id TEXT PRIMARY KEY, origin TEXT NOT NULL, name TEXT NOT NULL,
        redirects TEXT NOT NULL, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS issues_oauth_requests (
        id TEXT PRIMARY KEY, browser TEXT NOT NULL,
        client TEXT NOT NULL REFERENCES issues_oauth_clients(id) ON DELETE CASCADE,
        actor TEXT NOT NULL, redirect TEXT NOT NULL, challenge TEXT NOT NULL,
        scope TEXT NOT NULL, state TEXT NOT NULL, code TEXT UNIQUE, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS issues_oauth_grants (
        id TEXT PRIMARY KEY, client TEXT NOT NULL REFERENCES issues_oauth_clients(id) ON DELETE CASCADE,
        actor TEXT NOT NULL, redirect TEXT NOT NULL, scope TEXT NOT NULL, expires INTEGER NOT NULL,
        access TEXT UNIQUE, access_expires INTEGER, rotations INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS issues_oauth_refresh (
        hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES issues_oauth_grants(id) ON DELETE CASCADE,
        used INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS issues_oauth_requests_client_idx ON issues_oauth_requests(client);
      CREATE INDEX IF NOT EXISTS issues_oauth_grants_client_idx ON issues_oauth_grants(client);
      CREATE INDEX IF NOT EXISTS issues_oauth_refresh_grant_idx ON issues_oauth_refresh(grant_id);
      DROP TABLE IF EXISTS login;
      PRAGMA user_version = 6;
    `)
      initializeRuntimeConfigStorage(this.db)
      initializeIssueStorage(this.db)
      initializeScheduleStorage(this.db)
      if (version.user_version < 2) this.db.exec("DELETE FROM sessions")
      const created = this.db
        .prepare("INSERT OR IGNORE INTO settings VALUES (1,1,0,'pending',?,1)")
        .run(JSON.stringify(initialPolicy()))
      if (!created.changes && version.user_version < 6) {
        this.retireStatusNotifications()
        this.migratePolicy(version.user_version)
      }
      this.migrateCanvasTools(this.snapshot())
      this.db.exec("COMMIT")
    } catch (error) {
      this.db.exec("ROLLBACK")
      this.db.close()
      throw error
    }
  }
  private migrateCanvasTools(state: Snapshot) {
    const remember = this.db.prepare("INSERT OR IGNORE INTO known_tools VALUES (?)")
    const forget = this.db.prepare("DELETE FROM known_tools WHERE name=?")
    let tools = state.policy.tools
    for (const [previous, current] of [
      ["open_three_canvas", openCanvasToolName],
      ["build_three_project", threeProjectToolName],
      ["unpublish_three_scene", unpublishSceneToolName],
    ] as const) {
      // Move denied discoveries too. An existing decision under the new name wins.
      const known = forget.run(previous).changes
      const granted = tools.includes(previous)
      if (!known && !granted) continue
      const first = remember.run(current).changes
      if (granted)
        tools =
          first && !tools.includes(current)
            ? tools.map((name) => (name === previous ? current : name))
            : tools.filter((name) => name !== previous)
    }

    const retired = ["create_three_scene", "read_three_scene", "update_three_scene"]
    if (tools.some((name) => retired.includes(name))) {
      // Only the complete old capability could publish on a live canvas.
      const first = remember.run(openCanvasToolName).changes
      const complete = [...retired, threeProjectToolName, unpublishSceneToolName].every((name) =>
        tools.includes(name),
      )
      tools = tools.filter((name) => !retired.includes(name))
      if (first && complete && !tools.includes(openCanvasToolName)) tools.push(openCanvasToolName)
    }
    if (tools === state.policy.tools) return
    state.policy.tools = tools
    this.updateRegisteredPolicy(state.policy)
    this.audit("system", "tools.live-canvas", state.revision + 1, "migrated", "three-scenes")
  }

  /** The reverted feature wrote this field under schema v5. Keep its original row private. */
  private retireStatusNotifications() {
    const row = this.db.prepare("SELECT policy, revision FROM settings WHERE id=1").get() as {
      policy: string
      revision: number
    }
    const input = JSON.parse(row.policy)
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      !Object.hasOwn(input, "statusNotifications")
    )
      return
    this.db.exec(`CREATE TABLE IF NOT EXISTS retired_status_notifications (
      revision INTEGER PRIMARY KEY, applied INTEGER NOT NULL, status TEXT NOT NULL,
      policy TEXT NOT NULL, epoch INTEGER NOT NULL
    )`)
    this.db.exec(`INSERT INTO retired_status_notifications (revision, applied, status, policy, epoch)
      SELECT revision, applied, status, policy, epoch FROM settings WHERE id=1`)
    delete input.statusNotifications
    this.db
      .prepare(
        "UPDATE settings SET revision=revision+1, epoch=epoch+1, status='pending', policy=? WHERE id=1",
      )
      .run(JSON.stringify(input))
    this.audit(
      "system",
      "settings.retire-status-notifications",
      row.revision + 1,
      "retired",
      "statusNotifications",
    )
  }
  private migratePolicy(version: number) {
    const row = this.db.prepare("SELECT revision, policy FROM settings WHERE id=1").get() as {
      revision: number
      policy: string
    }
    const input = JSON.parse(row.policy)
    const notifications = input?.githubNotifications
    if (version < 5 && notifications && Object.hasOwn(notifications, "allowedUserIds")) {
      // Telegram recipient IDs never authorize GitHub authors.
      z.strictObject({
        allowedUserIds: z
          .array(z.number().int().positive().safe())
          .max(1000)
          .refine((ids) => new Set(ids).size === ids.length),
      }).parse(notifications)
      input.githubNotifications = { allowedUsernames: [] }
    }
    const migrated = migrateSharedPolicy(input)
    for (const key of ["tools", "skills"] as const) {
      const remember = this.db.prepare(`INSERT OR IGNORE INTO known_${key} VALUES (?)`)
      for (const name of migrated[key]) remember.run(name)
    }
    this.db
      .prepare(
        "UPDATE settings SET revision=revision+1, epoch=epoch+1, status='pending', policy=? WHERE id=1",
      )
      .run(JSON.stringify(migrated.policy))
    this.audit(
      "system",
      "settings.shared-policy",
      row.revision + 1,
      "migrated",
      `paused:${migrated.newlyPaused}`,
    )
  }
  snapshot(): Snapshot {
    const row = this.db.prepare("SELECT * FROM settings WHERE id=1").get() as {
      revision: number
      applied: number
      status: string
      policy: string
      epoch: number
    }
    return {
      revision: row.revision,
      epoch: row.epoch,
      applied: row.applied,
      status: row.status,
      policy: policySchema.parse(JSON.parse(row.policy)),
    }
  }
  hasAdminPasskey() {
    return Boolean(
      this.db.prepare("SELECT 1 FROM passkeys WHERE actor=?").get(String(this.adminId)),
    )
  }
  parsePolicyUpdate(input: unknown) {
    const policy = policySchema.parse(input)
    // Unlike a legacy database row, an older client's update has a current selection to keep.
    if (input && typeof input === "object" && !Object.hasOwn(input, "slashCommands"))
      policy.slashCommands = this.snapshot().policy.slashCommands
    return policy
  }
  /** persist must be synchronous; it shares this revision's transaction and rollback. */
  save(
    input: unknown,
    revision: number,
    actor: string,
    operation = "settings.update",
    target = "settings",
    persist?: () => void,
  ) {
    const policy = this.parsePolicyUpdate(input)
    try {
      validateReferences(policy)
    } catch (error) {
      throw new AdminError(
        400,
        error instanceof Error ? error.message : "Invalid settings references",
      )
    }
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const changed = this.db
        .prepare(
          "UPDATE settings SET revision=revision+1, epoch=epoch+1, status='pending', policy=? WHERE id=1 AND revision=?",
        )
        .run(JSON.stringify(policy), revision)
      if (!changed.changes) throw new AdminError(409, "Settings changed; reload before saving")
      // Once a grant is active, a later revocation must also survive a restart.
      this.db
        .prepare("DELETE FROM deferred_coding_tools WHERE name IN (SELECT value FROM json_each(?))")
        .run(JSON.stringify(policy.tools))
      this.audit(actor, operation, revision + 1, "saved", target)
      persist?.()
      this.db.exec("COMMIT")
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
    this.#policyChange.abort()
    this.#policyChange = new AbortController()
    return this.snapshot()
  }
  /** Keep the other backend's grants out of the active policy, especially its same-named bash. */
  selectCodingBackend(backend: "native" | "qemu") {
    const shared = ["read", "bash", "edit", "write"]
    const native = [...shared, "just_bash"]
    const names = backend === "native" ? native : shared
    const previous = this.db.prepare("SELECT * FROM coding_backend WHERE id=1").get()
    // Deferred grants belong to the active backend. Include them when saving it on a switch.
    const deferred = this.db
      .prepare("SELECT name FROM deferred_coding_tools ORDER BY rowid")
      .all()
      .map((row) => String(row.name))
    if (previous?.active === backend && !deferred.length) return names

    this.db.exec("BEGIN IMMEDIATE")
    try {
      const { policy, revision } = this.snapshot()
      // Before the split, unprefixed names always meant QEMU. No legacy grant meant host bash.
      const legacy = new Map([
        ["native_read", "read"],
        ["native_write", "write"],
        ["native_edit", "edit"],
        ["native_bash", "just_bash"],
      ])
      const saved: string[] = previous
        ? policySchema.shape.tools.parse(JSON.parse(String(previous.inactive_tools)))
        : policy.tools.flatMap((name) => legacy.get(name) ?? [])
      const active = policy.tools.filter((name) => !legacy.has(name))
      const switching = (previous?.active ?? "qemu") !== backend
      const inactive = switching
        ? [...active.filter((name) => native.includes(name)), ...deferred]
        : saved
      this.db
        .prepare("INSERT OR REPLACE INTO coding_backend VALUES (1,?,?)")
        .run(backend, JSON.stringify(inactive))
      if (!previous) {
        const forget = this.db.prepare("DELETE FROM known_tools WHERE name=?")
        for (const name of legacy.keys()) forget.run(name)
      }
      const retained = switching ? active.filter((name) => !native.includes(name)) : active
      const restore = switching ? saved : deferred
      const capacity = POLICY_MAX_NAMES - retained.length
      const restored = restore.slice(0, capacity)
      this.db.exec("DELETE FROM deferred_coding_tools")
      const defer = this.db.prepare("INSERT INTO deferred_coding_tools VALUES (?)")
      for (const name of restore.slice(capacity)) defer.run(name)

      // Invalidate open admin drafts even if both backends had identical selections.
      if (switching || active.length !== policy.tools.length || restored.length) {
        policy.tools = [...retained, ...restored]
        this.updateRegisteredPolicy(policy)
        this.audit("system", "tools.coding-backend", revision + 1, "migrated", backend)
      }
      this.db.exec("COMMIT")
      return names
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
  }
  /** Remember tools. Enable first-seen names only when enableNew is true. */
  registerTools(names: readonly string[], enableNew = true) {
    this.registerNames("tools", names, enableNew)
  }
  /** Enable first-seen skills without restoring manually removed selections. */
  registerSkills(names: string[]) {
    this.registerNames("skills", names)
  }
  private registerNames(key: "tools" | "skills", names: readonly string[], enableNew = true) {
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const state = this.snapshot()
      const remember = this.db.prepare(`INSERT OR IGNORE INTO known_${key} VALUES (?)`)
      if (!enableNew) {
        // Discovery can exceed the permission-list limit; validate each remembered name.
        for (const name of new Set(names)) {
          policySchema.shape[key].parse([name])
          remember.run(name)
        }
      }
      for (const name of state.policy[key]) remember.run(name)
      const capacity = POLICY_MAX_NAMES - state.policy[key].length
      const known = new Set(
        (this.db.prepare(`SELECT name FROM known_${key}`).all() as { name: string }[]).map(
          (row) => row.name,
        ),
      )
      // Leave overflow names unknown. Retry them when policy capacity is available.
      const added = [...new Set(names)].filter((name) => !known.has(name)).slice(0, capacity)
      for (const name of added) remember.run(name)
      if (added.length) {
        state.policy[key].push(...added)
        this.updateRegisteredPolicy(state.policy)
        this.audit("system", `${key}.register`, state.revision + 1, "enabled", added.join(", "))
      }
      this.db.exec("COMMIT")
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
  }
  private updateRegisteredPolicy(policy: Snapshot["policy"]) {
    // Pending and failed revisions remain unavailable until normal application.
    this.db
      .prepare(
        "UPDATE settings SET revision=revision+1, applied=CASE WHEN status='applied' AND applied=revision THEN revision+1 ELSE applied END, policy=? WHERE id=1",
      )
      .run(JSON.stringify(policySchema.parse(policy)))
  }

  audit(actor: string, operation: string, revision: number, outcome: string, target = "settings") {
    this.db
      .prepare(
        "INSERT INTO audit(actor,time,operation,revision,outcome,target) VALUES (?,?,?,?,?,?)",
      )
      .run(actor, Date.now(), operation, revision, outcome, target)
    this.db.exec("DELETE FROM audit WHERE id <= (SELECT COALESCE(MAX(id),0)-10000 FROM audit)")
  }
  applied(revision: number, success: boolean) {
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const changed = this.db
        .prepare(
          "UPDATE settings SET status=?, applied=CASE WHEN ? THEN ? ELSE applied END WHERE id=1 AND revision=?",
        )
        .run(success ? "applied" : "failed", Number(success), revision, revision)
      this.audit(
        "system",
        "settings.apply",
        revision,
        !changed.changes ? "stale" : success ? "applied" : "failed",
      )
      this.db.exec("COMMIT")
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
  }
  allows(chatId: number) {
    const state = this.snapshot()
    return (
      state.status === "applied" &&
      state.applied === state.revision &&
      isChatAllowed(state.policy, chatId)
    )
  }
  assertChat(chatId: number, revision?: number) {
    if (!this.allows(chatId) || (revision !== undefined && revision !== this.snapshot().revision))
      throw new AdminError(403, "Chat policy is unavailable or changed")
  }
  allowsTool(chatId: number, name: string, server?: string) {
    if (!this.allows(chatId)) return false
    const { policy } = this.snapshot()
    return policy.tools.includes(name) && (!server || policy.servers.includes(server))
  }
  /** Inferred inventory only creates rows. Missing observed fields preserve known metadata. */
  observe(id: number, type?: string, name?: string, source: "observed" | "inferred" = "observed") {
    if (!Number.isSafeInteger(id) || id === 0) return
    const count = this.db.prepare("SELECT COUNT(*) AS n FROM chats").get() as { n: number }
    if (count.n >= 1000 && !this.db.prepare("SELECT id FROM chats WHERE id=?").get(id)) return
    const observedName = name?.trim()
    const knownName = observedName && observedName !== String(id) ? observedName.slice(0, 128) : ""
    const knownType = type?.trim().slice(0, 32) ?? ""
    this.db
      .prepare(
        `INSERT INTO chats VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET
          type=CASE WHEN ?='observed' AND excluded.type<>'' THEN excluded.type ELSE chats.type END,
          name=CASE WHEN ?='observed' AND excluded.name<>'' THEN excluded.name ELSE chats.name END`,
      )
      .run(id, knownType, knownName, source, source)
  }
  listChats(offset: number, filters?: ChatFilters): Chat[] {
    const clauses: string[] = []
    const values: (string | number)[] = []
    if (filters?.id !== undefined) {
      clauses.push("id=?")
      values.push(filters.id)
    }
    if (filters?.q) {
      // instr treats %, _, and backslash literally. IDs are complete canonical numeric values.
      const numeric = /^-?[1-9]\d*$/.test(filters.q) && Number.isSafeInteger(Number(filters.q))
      clauses.push(
        "((trim(name)<>CAST(id AS TEXT) AND instr(chat_lower(name),chat_lower(?))>0) OR id=?)",
      )
      values.push(filters.q, numeric ? Number(filters.q) : 0)
    }
    return this.db
      .prepare(
        `SELECT * FROM chats ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""} ORDER BY id LIMIT 100 OFFSET ?`,
      )
      .all(...values, offset) as Chat[]
  }
  listAudit(offset: number, filters: AuditFilters = {}): AuditEntry[] {
    const clauses: string[] = []
    const values: (string | number)[] = []
    for (const key of ["actor", "operation", "outcome"] as const) {
      if (filters[key] !== undefined) {
        clauses.push(`${key} = ?`)
        values.push(filters[key])
      }
    }
    if (filters.from !== undefined) {
      clauses.push("time >= ?")
      values.push(filters.from)
    }
    if (filters.to !== undefined) {
      clauses.push("time <= ?")
      values.push(filters.to)
    }
    return this.db
      .prepare(
        `SELECT * FROM audit ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""} ORDER BY id DESC LIMIT 100 OFFSET ?`,
      )
      .all(...values, offset) as AuditEntry[]
  }
  createSession(actor: string, now = Date.now()) {
    this.prune(now)
    const value = token()
    const csrf = token()
    this.db
      .prepare("INSERT INTO sessions VALUES (?,?,?,?,?)")
      .run(digest(value), csrf, actor, now, now)
    return { value, csrf }
  }
  session(value: string, now = Date.now()) {
    this.prune(now)
    const row = this.db.prepare("SELECT * FROM sessions WHERE hash=?").get(digest(value)) as
      | { csrf: string; actor: string; created: number; touched: number }
      | undefined
    if (!row || !this.adminId || row.actor !== String(this.adminId)) return undefined
    this.db.prepare("UPDATE sessions SET touched=? WHERE hash=?").run(now, digest(value))
    return row
  }
  /** Background authorization checks must not keep a browser session alive. */
  sessionDeadline(hash: string, now = Date.now()): number | undefined {
    const row = this.db
      .prepare("SELECT actor,created,touched FROM sessions WHERE hash=?")
      .get(hash) as { actor: string; created: number; touched: number } | undefined
    if (!this.adminId || !row || row.actor !== String(this.adminId)) return undefined
    const deadline = Math.min(row.created + sessionMaxAgeMs, row.touched + sessionIdleTimeoutMs)
    return deadline > now ? deadline : undefined
  }
  revoke(value: string) {
    this.db.prepare("DELETE FROM sessions WHERE hash=?").run(digest(value))
  }
  prune(now = Date.now()) {
    this.db
      .prepare("DELETE FROM sessions WHERE created<=? OR touched<=?")
      .run(now - sessionMaxAgeMs, now - sessionIdleTimeoutMs)
    this.db.prepare("DELETE FROM passkey_setup WHERE created<=?").run(now - 5 * 60_000)
    this.db.prepare("DELETE FROM passkey_challenges WHERE created<=?").run(now - 5 * 60_000)
  }
  close() {
    this.#policyChange.abort()
    this.db.close()
  }
}
