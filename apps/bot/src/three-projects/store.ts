import { randomBytes } from "node:crypto"
import { chmodSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { threeSceneIdSchema } from "@narumitw/sumire-contracts/three-scenes"
import type { ReadProjectInput, ReadProjectResult } from "@narumitw/sumire-pi-threejs"
import {
  assertDirectory,
  digest,
  ensureDirectory,
  makeManifest,
  parseState,
  readArtifact,
  readState,
  readVerified,
  syncDirectory,
  writeArtifact,
  writeState,
} from "@narumitw/sumire-three-projects/artifacts"
import { validateThreeProjectBaseDomain } from "@narumitw/sumire-three-projects/domain"
import {
  type ProjectArtifact,
  type ProjectFile,
  type ProjectSource,
  threeProjectIdPattern,
  threeProjectLimits,
} from "@narumitw/sumire-three-projects/types"
import type { SceneOwner, SceneStore } from "../scenes/store.js"
import { readProjectPage } from "./read.js"
import { type ProjectOwner, type ProjectTarget, validProjectOwner } from "./types.js"

const draftLifetime = 24 * 60 * 60 * 1000
const approvalLifetime = 30 * 60 * 1000
const draftsPerCreator = 4
const projectsPerCreator = 10
const totalProjects = 32
const totalDrafts = 32
const retainedBindings = 32
const retainedReceipts = 32
const id = () => randomBytes(16).toString("hex")

export class ApprovalError extends Error {}

type ProjectRow = {
  id: string
  user_id: number
  chat_id: number
  topic_id: number
  state: string | null
  latest: string | null
  previous: string | null
}
type DraftRow = {
  id: string
  project_id: string
  canvas_id: string | null
  revision: number
  manifest: string
  desktop: string
  mobile: string
  created_at: number
  approved: number
  message_id: number | null
  token: string | null
  expires_at: number | null
}
type PublicationStage = "checkpoint" | "final"
type OperationRow = {
  token: string
  project_id: string
  kind: "publish" | "withdraw"
  canvas_id: string | null
  live_request: string | null
  stage: PublicationStage
  message_id: number
  expected: string | null
  next: string
  draft_id: string | null
  withdraw_token: string | null
  bound_message_id: number | null
  done: number
}

type StoreOptions = { database: string; drafts: string; publicPath: string; baseDomain: string }

const schema = `
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    chat_id INTEGER NOT NULL,
    topic_id INTEGER NOT NULL DEFAULT 0,
    state TEXT,
    latest TEXT,
    previous TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS project_sources (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    state TEXT NOT NULL,
    source TEXT NOT NULL,
    PRIMARY KEY (project_id, state)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS drafts (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    request TEXT NOT NULL,
    revision INTEGER NOT NULL,
    was_new INTEGER NOT NULL,
    manifest TEXT NOT NULL,
    desktop TEXT NOT NULL,
    mobile TEXT NOT NULL,
    browser_version TEXT NOT NULL,
    desktop_width INTEGER NOT NULL, desktop_height INTEGER NOT NULL,
    mobile_width INTEGER NOT NULL, mobile_height INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    approved INTEGER NOT NULL DEFAULT 1,
    message_id INTEGER,
    token TEXT UNIQUE,
    expires_at INTEGER
  ) STRICT;
  CREATE TABLE IF NOT EXISTS bindings (
    chat_id INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    binding_key TEXT NOT NULL,
    PRIMARY KEY (chat_id, message_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS operations (
    token TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('publish', 'withdraw')),
    message_id INTEGER NOT NULL,
    expected TEXT,
    next TEXT NOT NULL,
    draft_id TEXT,
    withdraw_token TEXT UNIQUE,
    bound_message_id INTEGER,
    done INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS one_pending_operation ON operations(project_id) WHERE done=0;
`

const positiveId = (value: number) => Number.isSafeInteger(value) && value > 0
const revision = (state: string | null) => (state ? parseState(state).revision : 0)
const requireMessage = (value: number) => {
  if (!positiveId(value)) throw new ApprovalError("Invalid Telegram project message")
}
const requireOwner = (owner: ProjectOwner) => {
  if (!validProjectOwner(owner)) throw new ApprovalError("Invalid Telegram project owner")
}
const unavailable = () => new ApprovalError("Three.js project approval is unavailable")
const savedDraft = ({ id, project_id, revision }: DraftRow) => ({
  id,
  projectId: project_id,
  revision,
})

/** The bot is the only writer. The display service never opens the database or drafts. */
export class ThreeProjectStore {
  readonly #db: DatabaseSync
  readonly #baseDomain: string

  constructor(private readonly options: StoreOptions) {
    this.#baseDomain = validateThreeProjectBaseDomain(options.baseDomain)
    ensureDirectory(dirname(options.database), 0o700)
    ensureDirectory(options.drafts, 0o700)
    ensureDirectory(options.publicPath)
    this.#db = new DatabaseSync(options.database, { timeout: 5000 })
    try {
      chmodSync(options.database, 0o600)
      // Intents and receipts must survive loss of the bot process or machine.
      this.#db.exec("PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;")
      this.#transaction(() => {
        this.#db.exec(schema)
        if (!this.#get("SELECT 1 FROM pragma_table_info('projects') WHERE name='topic_id'"))
          this.#db.exec("ALTER TABLE projects ADD COLUMN topic_id INTEGER NOT NULL DEFAULT 0")
        if (!this.#get("SELECT 1 FROM pragma_table_info('drafts') WHERE name='canvas_id'"))
          this.#db.exec("ALTER TABLE drafts ADD COLUMN canvas_id TEXT")
        if (!this.#get("SELECT 1 FROM pragma_table_info('operations') WHERE name='canvas_id'"))
          this.#db.exec("ALTER TABLE operations ADD COLUMN canvas_id TEXT")
        if (!this.#get("SELECT 1 FROM pragma_table_info('operations') WHERE name='live_request'"))
          this.#db.exec("ALTER TABLE operations ADD COLUMN live_request TEXT")
        if (!this.#get("SELECT 1 FROM pragma_table_info('operations') WHERE name='stage'"))
          this.#db.exec(
            "ALTER TABLE operations ADD COLUMN stage TEXT NOT NULL DEFAULT 'final' CHECK (stage IN ('checkpoint', 'final'))",
          )
        this.#db.exec("CREATE INDEX IF NOT EXISTS release_canvas ON operations(canvas_id)")
      })
    } catch (error) {
      this.#db.close()
      throw error
    }
  }

  get publicPath(): string {
    return this.options.publicPath
  }

  close(): void {
    this.#db.close()
  }

  boundProjectId(owner: ProjectOwner, messageId: number): string | undefined {
    requireOwner(owner)
    if (!positiveId(messageId)) return undefined
    return this.#get<{ id: string }>(
      `SELECT p.id FROM bindings b JOIN projects p ON p.id=b.project_id AND p.chat_id=b.chat_id
       WHERE b.chat_id=? AND b.message_id=? AND p.user_id=? AND p.topic_id=?`,
      owner.chatId,
      messageId,
      owner.userId,
      owner.topicId ?? 0,
    )?.id
  }

  /** A legacy publication notice may link a live canvas. Preview buttons never grant group access. */
  publishedCanvasForReply(actor: ProjectOwner, messageId: number) {
    requireOwner(actor)
    if (!positiveId(messageId)) return
    return this.#get<{ canvasId: string; projectId: string }>(
      `SELECT o.canvas_id AS canvasId, p.id AS projectId
       FROM bindings b JOIN projects p ON p.id=b.project_id AND p.chat_id=b.chat_id
       JOIN operations o ON o.project_id=p.id AND o.token=b.binding_key
       WHERE b.chat_id=? AND b.message_id=? AND p.topic_id=? AND (p.chat_id<0 OR p.user_id=?)
       AND o.kind='publish' AND o.done=1 AND o.bound_message_id=b.message_id AND o.canvas_id IS NOT NULL`,
      actor.chatId,
      messageId,
      actor.topicId ?? 0,
      actor.userId,
    )
  }

  target(owner: ProjectOwner, reference?: number | string): ProjectTarget | undefined {
    requireOwner(owner)
    const id = typeof reference === "number" ? this.boundProjectId(owner, reference) : reference
    if (!id) return undefined
    const project = this.#owned(owner, id)
    this.#checkState(project.id, project.state)
    return { projectId: project.id, revision: revision(project.state) }
  }

  canvasForProject(owner: ProjectOwner, projectId: string): string | undefined {
    requireOwner(owner)
    const row = this.#get<{ canvas_id: string | null }>(
      `SELECT CASE WHEN p.latest IS NOT NULL THEN
         (SELECT canvas_id FROM operations WHERE project_id=p.id AND kind='publish' AND done=1 AND next=p.latest)
       ELSE
         (SELECT canvas_id FROM drafts WHERE project_id=p.id AND canvas_id IS NOT NULL ORDER BY rowid DESC LIMIT 1)
       END AS canvas_id FROM projects p WHERE id=? AND user_id=? AND chat_id=? AND topic_id=?`,
      projectId,
      owner.userId,
      owner.chatId,
      owner.topicId ?? 0,
    )
    return row?.canvas_id ?? undefined
  }

  targetForCanvas(owner: ProjectOwner, canvasId: string): ProjectTarget | undefined {
    requireOwner(owner)
    const owned = this.#all<{ id: string }>(
      "SELECT id FROM projects WHERE user_id=? AND chat_id=? AND topic_id=?",
      owner.userId,
      owner.chatId,
      owner.topicId ?? 0,
    )
    const matches = owned.filter(({ id }) => this.canvasForProject(owner, id) === canvasId)
    if (matches.length > 1) throw unavailable()
    return this.target(owner, matches[0]?.id)
  }

  #activeCanvasOperation(owner: SceneOwner, canvasId: string): OperationRow | undefined {
    const op = this.#get<OperationRow>(
      `SELECT o.* FROM operations o JOIN projects p ON p.id=o.project_id AND p.state=o.next AND p.latest=o.next
       WHERE o.canvas_id=? AND o.kind='publish' AND o.done=1
       AND p.user_id=? AND p.chat_id=? AND p.topic_id=?
       AND NOT EXISTS (SELECT 1 FROM operations WHERE project_id=p.id AND done=0)
       ORDER BY o.rowid DESC LIMIT 1`,
      canvasId,
      owner.userId,
      owner.chatId,
      owner.topicId ?? 0,
    )
    if (op && readState(this.#projectDir(op.project_id)) === op.next) return op
  }

  /** Resolve a single committed release. The caller also checks the canvas is still public. */
  activeCanvasRelease(owner: SceneOwner, canvasId: string) {
    const op = this.#activeCanvasOperation(owner, canvasId)
    if (!op) return
    const { revision, manifest } = parseState(op.next)
    if (manifest) return { projectId: op.project_id, revision, manifest }
  }

  readCanvasProject(
    owner: SceneOwner,
    canvasId: string,
    scenes: Pick<SceneStore, "canvasDelivery" | "publicCanvas">,
    input: ReadProjectInput,
  ): ReadProjectResult | undefined {
    if (
      !scenes.publicCanvas(canvasId) ||
      typeof scenes.canvasDelivery(owner, canvasId) !== "number"
    )
      return
    const op = this.#activeCanvasOperation(owner, canvasId)
    if (!op) return
    const { revision, manifest } = parseState(op.next)
    if (!manifest) return
    if (input.revision !== undefined && input.revision !== revision)
      return { error: "The project revision changed. List files again before editing." }
    const snapshot = this.#get<{ source: string }>(
      "SELECT source FROM project_sources WHERE project_id=? AND state=?",
      op.project_id,
      op.next,
    )
    const dir = this.#revisionDir(op.project_id, revision)
    assertDirectory(dirname(dir))
    return readProjectPage(
      input,
      { canvasId, revision, stage: op.stage },
      dir,
      manifest,
      snapshot && JSON.parse(snapshot.source),
    )
  }

  /** Read only a committed live binding. The caller must check visibility in the scene store. */
  canvasReceipt(
    owner: ProjectOwner,
    requestId: string,
    canvasId: string,
    stage: PublicationStage,
  ): ProjectTarget | undefined {
    if (!validProjectOwner(owner) || !requestId || !threeSceneIdSchema.safeParse(canvasId).success)
      return
    const op = this.#activeCanvasOperation({ ...owner, topicId: owner.topicId ?? null }, canvasId)
    if (!op || op.live_request !== digest(requestId) || op.stage !== stage) return
    const { revision, manifest } = parseState(op.next)
    if (manifest) return { projectId: op.project_id, revision }
  }

  /** Publish only fresh worker output, never a draft saved under the preview contract. */
  publishCanvas(
    owner: ProjectOwner,
    target: ProjectTarget | undefined,
    requestId: string,
    artifact: ProjectArtifact,
    canvasId: string,
    scenes: Pick<SceneStore, "canvasDelivery" | "publicCanvas">,
    authorize: () => void,
    stage: PublicationStage = "final",
    source?: ProjectSource | "previous",
  ) {
    requireOwner(owner)
    if (
      !requestId ||
      !threeSceneIdSchema.safeParse(canvasId).success ||
      (stage !== "checkpoint" && stage !== "final")
    )
      throw unavailable()
    const actor = { ...owner, topicId: owner.topicId ?? null }
    const messageId = scenes.canvasDelivery(actor, canvasId)
    if (typeof messageId !== "number") throw unavailable()
    requireMessage(messageId)
    const check = () => {
      authorize()
      if (!scenes.publicCanvas(canvasId) || scenes.canvasDelivery(actor, canvasId) !== messageId)
        throw unavailable()
    }
    check()
    const request = digest(requestId)
    const manifest = digest(makeManifest(artifact.files))
    const receipt = this.#get<OperationRow>(
      `SELECT o.* FROM operations o JOIN projects p ON p.id=o.project_id
       WHERE o.live_request=? AND p.user_id=? AND p.chat_id=? AND p.topic_id=?`,
      request,
      owner.userId,
      owner.chatId,
      owner.topicId ?? 0,
    )
    if (receipt) {
      if (
        receipt.canvas_id !== canvasId ||
        receipt.message_id !== messageId ||
        receipt.stage !== stage ||
        (target && target.projectId !== receipt.project_id) ||
        parseState(receipt.next).manifest !== manifest ||
        this.#activeCanvasOperation(actor, canvasId)?.token !== receipt.token
      )
        throw unavailable()
      return { projectId: receipt.project_id, revision: revision(receipt.next) }
    }
    this.#pruneDrafts()
    const op = this.#transaction(() => {
      const project = target
        ? this.#owned(owner, target.projectId)
        : this.#createProject(owner, canvasId)
      if (
        target &&
        (revision(project.state) !== target.revision ||
          this.canvasForProject(owner, project.id) !== canvasId)
      )
        throw unavailable()
      this.#bind(owner, project.id, messageId, `canvas:${canvasId}`)
      const intent = this.#intent(project, this.#newToken(), "publish", messageId, {
        manifest,
        canvas_id: canvasId,
        live_request: request,
        stage,
      })
      // Save private source with the intent, never in the public revision directory.
      if (source === "previous") {
        if (project.previous && parseState(project.previous).manifest === manifest)
          this.#run(
            `INSERT INTO project_sources SELECT project_id, ?, source FROM project_sources
             WHERE project_id=? AND state=?`,
            intent.next,
            project.id,
            project.previous,
          )
      } else if (source) {
        this.#run(
          "INSERT INTO project_sources VALUES (?,?,?)",
          project.id,
          intent.next,
          JSON.stringify(source),
        )
      }
      return intent
    })
    this.#advance(op, check, artifact.files)
    return { projectId: op.project_id, revision: revision(op.next) }
  }

  save(
    owner: ProjectOwner,
    target: ProjectTarget | undefined,
    requestId: string,
    artifact: ProjectArtifact,
    retryReference?: string,
    canvasId?: string,
  ) {
    requireOwner(owner)
    if (canvasId !== undefined && !threeSceneIdSchema.safeParse(canvasId).success)
      throw new Error("Invalid Three.js canvas ID")
    if (retryReference !== undefined && (target || !retryReference.startsWith("retry:")))
      throw new Error("Invalid Three.js retry")
    if (!requestId || requestId.length > 512) throw new Error("Invalid Three.js build request ID")
    this.#pruneDrafts()
    const request = digest(retryReference ?? requestId)
    try {
      return this.#transaction(() => {
        const existing = this.#get<DraftRow & { was_new: number }>(
          `SELECT d.* FROM drafts d JOIN projects p ON p.id=d.project_id
           WHERE d.request=? AND p.user_id=? AND p.chat_id=? AND p.topic_id=?`,
          request,
          owner.userId,
          owner.chatId,
          owner.topicId ?? 0,
        )
        if (existing) {
          if (
            target
              ? existing.project_id !== target.projectId ||
                existing.revision !== target.revision ||
                existing.was_new
              : !existing.was_new
          )
            throw new Error("Three.js build request already belongs to another target")
          if (existing.canvas_id !== (canvasId ?? null))
            throw new Error("Three.js build request already belongs to another canvas")
          if (!retryReference) return savedDraft(existing)
          // SQLite can commit before the durable retry link. Replace only the
          // unsent draft with this attempt's freshly validated artifact.
          if (
            existing.message_id !== null ||
            existing.token !== null ||
            !existing.approved ||
            this.#owned(owner, existing.project_id).state !== null
          )
            throw unavailable()
          this.#run("DELETE FROM drafts WHERE id=?", existing.id)
        }
        const project = target ? this.#owned(owner, target.projectId) : undefined
        const projectId =
          project?.id ?? existing?.project_id ?? this.#createProject(owner, canvasId).id
        if (target && project) {
          this.#checkState(project.id, project.state)
          if (revision(project.state) !== target.revision)
            throw new ApprovalError("Three.js project revision changed; start a new build")
        }
        this.#makeDraftRoom(owner, projectId)
        const manifest = makeManifest(artifact.files)
        const { desktop, mobile, browserVersion } = artifact
        if (
          ![desktop, mobile].every(
            (image) =>
              Buffer.isBuffer(image) &&
              image.length > 0 &&
              image.length <= threeProjectLimits.previewBytes,
          ) ||
          typeof browserVersion !== "string" ||
          !browserVersion ||
          browserVersion.length > 200
        )
          throw new Error("Invalid Three.js preview images or browser version")
        const build = id()
        const draftPath = join(this.options.drafts, build)
        writeArtifact(draftPath, manifest, artifact.files)
        writeFileSync(join(draftPath, "desktop"), desktop, { flag: "wx", flush: true })
        writeFileSync(join(draftPath, "mobile"), mobile, { flag: "wx", flush: true })
        syncDirectory(draftPath)
        const base = target?.revision ?? 0
        this.#run(
          `INSERT INTO drafts (id,project_id,request,revision,was_new,manifest,desktop,mobile,browser_version,
           desktop_width,desktop_height,mobile_width,mobile_height,created_at,canvas_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          build,
          projectId,
          request,
          base,
          target ? 0 : 1,
          digest(manifest),
          digest(desktop),
          digest(mobile),
          browserVersion,
          threeProjectLimits.desktop.width,
          threeProjectLimits.desktop.height,
          threeProjectLimits.mobile.width,
          threeProjectLimits.mobile.height,
          Date.now(),
          canvasId ?? null,
        )
        return { id: build, projectId, revision: base }
      })
    } finally {
      this.#pruneDraftFiles()
    }
  }

  preview(owner: ProjectOwner, id: string) {
    requireOwner(owner)
    const draft = this.#ownedDraft(owner, "d.id", id)
    if (!draft || !this.#canPreview(draft)) return undefined
    const dir = join(this.options.drafts, draft.id)
    assertDirectory(dir)
    return {
      ...savedDraft(draft),
      messageId: draft.message_id ?? undefined,
      desktop: readVerified(join(dir, "desktop"), threeProjectLimits.previewBytes, draft.desktop),
      mobile: readVerified(join(dir, "mobile"), threeProjectLimits.previewBytes, draft.mobile),
    }
  }

  bindPreview(
    owner: ProjectOwner,
    id: string,
    messageId: number,
    screenshots: readonly number[] = [],
  ): string {
    requireOwner(owner)
    requireMessage(messageId)
    return this.#transaction(() => {
      const draft = this.#ownedDraft(owner, "d.id", id)
      if (!draft || !this.#canPreview(draft)) throw unavailable()
      if (draft.token) {
        if (draft.message_id !== messageId) throw unavailable()
        return draft.token
      }
      for (const screenshot of screenshots) {
        requireMessage(screenshot)
        this.#bind(owner, draft.project_id, screenshot, id)
      }
      this.#bind(owner, draft.project_id, messageId, id)
      const token = this.#newToken()
      this.#run(
        "UPDATE drafts SET token=?,message_id=?,expires_at=? WHERE id=?",
        token,
        messageId,
        Date.now() + approvalLifetime,
        id,
      )
      return token
    })
  }

  confirm(owner: ProjectOwner, token: string, messageId: number, authorize: () => void) {
    requireOwner(owner)
    requireMessage(messageId)
    const receipt = this.#ownedOperation(owner, token, "publish", messageId)
    if (receipt) {
      authorize()
      if (!receipt.done) this.#advance(receipt, authorize)
      return this.#publication(this.#operation(token))
    }
    const draft = this.#ownedDraft(owner, "d.token", token)
    if (!draft || draft.message_id !== messageId || !this.#eligible(draft)) throw unavailable()
    authorize()
    const op = this.#transaction(() => {
      const current = this.#ownedDraft(owner, "d.token", token)
      if (!current || !this.#eligible(current)) throw unavailable()
      const project = this.#project(current.project_id)
      if (revision(project.state) !== current.revision)
        throw new ApprovalError("Three.js project revision changed; start a new build")
      return this.#intent(project, token, "publish", messageId, current)
    })
    this.#advance(op, authorize)
    return this.#publication(this.#operation(token))
  }

  bindPublication(
    owner: ProjectOwner,
    projectId: string,
    withdrawToken: string,
    messageId: number,
  ): void {
    requireOwner(owner)
    requireMessage(messageId)
    this.#transaction(() => {
      this.#owned(owner, projectId)
      const publication = this.#get<OperationRow>(
        "SELECT * FROM operations WHERE project_id=? AND withdraw_token=? AND done=1",
        projectId,
        withdrawToken,
      )
      if (
        !publication ||
        (publication.bound_message_id !== null && publication.bound_message_id !== messageId)
      )
        throw unavailable()
      this.#requireCurrent(publication)
      this.#bind(owner, projectId, messageId, publication.token)
      this.#run(
        "UPDATE operations SET bound_message_id=? WHERE token=?",
        messageId,
        publication.token,
      )
    })
  }

  withdraw(
    owner: ProjectOwner,
    token: string,
    messageId: number,
    authorize: () => void,
  ): { url: string } {
    requireOwner(owner)
    requireMessage(messageId)
    const receipt = this.#ownedOperation(owner, token, "withdraw", messageId)
    if (receipt) {
      authorize()
      if (!receipt.done) this.#advance(receipt, authorize)
      this.#requireCurrent(this.#operation(token))
      return { url: this.#url(receipt.project_id) }
    }
    const publication = this.#get<OperationRow>(
      `SELECT o.* FROM operations o JOIN projects p ON p.id=o.project_id
       WHERE o.withdraw_token=? AND o.bound_message_id=? AND o.done=1 AND p.user_id=? AND p.chat_id=? AND p.topic_id=?`,
      token,
      messageId,
      owner.userId,
      owner.chatId,
      owner.topicId ?? 0,
    )
    if (!publication) throw unavailable()
    authorize()
    const op = this.#transaction(() => {
      const project = this.#project(publication.project_id)
      if (project.state !== publication.next) throw unavailable()
      return this.#intent(project, token, "withdraw", messageId)
    })
    this.#advance(op, authorize)
    return { url: this.#url(op.project_id) }
  }

  invalidateChat(chatId: number): void {
    this.#run(
      "UPDATE drafts SET approved=0 WHERE project_id IN (SELECT id FROM projects WHERE chat_id=?)",
      chatId,
    )
  }

  previous(owner: ProjectOwner, target: ProjectTarget): ProjectFile[] | undefined {
    requireOwner(owner)
    const project = this.#owned(owner, target.projectId)
    this.#checkState(project.id, project.state)
    if (target.revision !== revision(project.state))
      throw new ApprovalError("Three.js project revision changed")
    if (!project.state) return undefined
    // If the latest release was withdrawn, prefer the preceding release for recovery.
    const state =
      project.previous ?? (parseState(project.state).manifest ? null : this.#latestIfFinal(project))
    if (!state) return undefined
    const previous = parseState(state)
    if (!previous.manifest) throw new Error("Missing Three.js artifact digest")
    return this.#readPublicArtifact(project.id, previous.revision, previous.manifest)
  }

  recover(authorize: (owner: ProjectOwner) => void): void {
    const errors: unknown[] = []
    for (const op of this.#all<OperationRow>("SELECT * FROM operations WHERE done=0")) {
      const project = this.#project(op.project_id)
      try {
        this.#advance(op, () =>
          authorize({
            userId: project.user_id,
            chatId: project.chat_id,
            ...(project.topic_id !== 0 ? { topicId: project.topic_id } : {}),
          }),
        )
      } catch (error) {
        if (!(error instanceof ApprovalError)) errors.push(error)
      }
    }
    this.#pruneDrafts()
    this.#pruneDraftFiles()
    try {
      this.#pruneOrphanPublic()
    } catch (error) {
      errors.push(error)
    }
    for (const project of this.#all<ProjectRow>("SELECT * FROM projects WHERE state IS NOT NULL")) {
      try {
        this.#prunePublic(project.id)
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length) throw new AggregateError(errors, "Could not recover Three.js publications")
  }

  #get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.#db.prepare(sql).get(...params) as T | undefined
  }

  #all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.#db.prepare(sql).all(...params) as T[]
  }

  #run(sql: string, ...params: SQLInputValue[]): void {
    this.#db.prepare(sql).run(...params)
  }

  #count(sql: string, ...params: SQLInputValue[]): number {
    return this.#get<{ count: number }>(sql, ...params)?.count ?? 0
  }

  #transaction<T>(run: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE")
    try {
      const result = run()
      this.#db.exec("COMMIT")
      return result
    } catch (error) {
      this.#db.exec("ROLLBACK")
      throw error
    }
  }

  #createProject(owner: ProjectOwner, canvasId?: string): ProjectRow {
    // Concurrent first builds on the same canvas must not create two projects.
    if (canvasId && this.targetForCanvas(owner, canvasId)) throw unavailable()
    if (
      this.#count("SELECT count(*) AS count FROM projects WHERE user_id=?", owner.userId) >=
        projectsPerCreator ||
      this.#count("SELECT count(*) AS count FROM projects") >= totalProjects
    )
      throw new Error("Three.js project limit reached")
    const projectId = id()
    this.#run(
      "INSERT INTO projects (id,user_id,chat_id,topic_id) VALUES (?,?,?,?)",
      projectId,
      owner.userId,
      owner.chatId,
      owner.topicId ?? 0,
    )
    return this.#project(projectId)
  }

  #owned(owner: ProjectOwner, id: string): ProjectRow {
    const project = this.#get<ProjectRow>(
      "SELECT * FROM projects WHERE id=? AND user_id=? AND chat_id=? AND topic_id=?",
      id,
      owner.userId,
      owner.chatId,
      owner.topicId ?? 0,
    )
    if (!project) throw unavailable()
    return project
  }

  #project(id: string): ProjectRow {
    const project = this.#get<ProjectRow>("SELECT * FROM projects WHERE id=?", id)
    if (!project) throw new Error("Missing Three.js project record")
    return project
  }

  #ownedDraft(owner: ProjectOwner, field: "d.id" | "d.token", value: string): DraftRow | undefined {
    if (!threeProjectIdPattern.test(value)) return undefined
    return this.#get<DraftRow>(
      `SELECT d.* FROM drafts d JOIN projects p ON p.id=d.project_id WHERE ${field}=? AND p.user_id=? AND p.chat_id=? AND p.topic_id=?`,
      value,
      owner.userId,
      owner.chatId,
      owner.topicId ?? 0,
    )
  }

  #ownedOperation(
    owner: ProjectOwner,
    token: string,
    kind: OperationRow["kind"],
    messageId: number,
  ): OperationRow | undefined {
    if (!threeProjectIdPattern.test(token)) throw unavailable()
    const op = this.#get<OperationRow>(
      `SELECT o.* FROM operations o JOIN projects p ON p.id=o.project_id
       WHERE o.token=? AND o.kind=? AND o.message_id=? AND p.user_id=? AND p.chat_id=? AND p.topic_id=?`,
      token,
      kind,
      messageId,
      owner.userId,
      owner.chatId,
      owner.topicId ?? 0,
    )
    return op
  }

  #bind(owner: ProjectOwner, projectId: string, messageId: number, key: string): void {
    const binding = this.#get<{ project_id: string; binding_key: string }>(
      "SELECT project_id,binding_key FROM bindings WHERE chat_id=? AND message_id=?",
      owner.chatId,
      messageId,
    )
    if (binding && (binding.project_id !== projectId || binding.binding_key !== key))
      throw unavailable()
    this.#run(
      "INSERT OR IGNORE INTO bindings (chat_id,message_id,project_id,binding_key) VALUES (?,?,?,?)",
      owner.chatId,
      messageId,
      projectId,
      key,
    )
    this.#run(
      `DELETE FROM bindings WHERE project_id=? AND message_id NOT IN
       (SELECT message_id FROM bindings WHERE project_id=? ORDER BY message_id DESC LIMIT ?)`,
      projectId,
      projectId,
      retainedBindings,
    )
  }

  #newToken(): string {
    const token = id()
    if (
      this.#get(
        "SELECT token FROM drafts WHERE token=? UNION SELECT token FROM operations WHERE token=? OR withdraw_token=?",
        token,
        token,
        token,
      )
    )
      throw new Error("Three.js project token collision")
    return token
  }

  #canPreview(draft: DraftRow): boolean {
    if (
      !draft.approved ||
      draft.created_at + draftLifetime <= Date.now() ||
      (draft.expires_at !== null && draft.expires_at <= Date.now())
    )
      return false
    const project = this.#project(draft.project_id)
    this.#checkState(project.id, project.state)
    return draft.revision === revision(project.state)
  }

  #eligible(draft: DraftRow): boolean {
    const now = Date.now()
    return (
      !!draft.approved &&
      draft.expires_at !== null &&
      draft.expires_at > now &&
      draft.created_at + draftLifetime > now
    )
  }

  #intent(
    project: ProjectRow,
    token: string,
    kind: OperationRow["kind"],
    messageId: number,
    release?: {
      id?: string
      manifest: string
      canvas_id: string | null
      live_request?: string
      stage?: PublicationStage
    },
  ): OperationRow {
    if (this.#get("SELECT 1 FROM operations WHERE project_id=? AND done=0", project.id))
      throw new ApprovalError("A Three.js project change is awaiting recovery")
    this.#checkState(project.id, project.state)
    const next = JSON.stringify({
      revision: revision(project.state) + 1,
      manifest: release?.manifest ?? null,
    })
    parseState(next)
    this.#run(
      `INSERT INTO operations (token,project_id,kind,message_id,expected,next,draft_id,withdraw_token,canvas_id,live_request,stage)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      token,
      project.id,
      kind,
      messageId,
      project.state,
      next,
      release?.id ?? null,
      release?.id ? this.#newToken() : null,
      release?.canvas_id ?? null,
      release?.live_request ?? null,
      release?.stage ?? "final",
    )
    return this.#operation(token)
  }

  #operation(token: string): OperationRow {
    const op = this.#get<OperationRow>("SELECT * FROM operations WHERE token=?", token)
    if (!op) throw new Error("Missing Three.js project operation")
    return op
  }

  #pendingDraft(op: OperationRow): DraftRow {
    const draft = this.#get<DraftRow>(
      "SELECT * FROM drafts WHERE id=? AND token=? AND project_id=?",
      op.draft_id,
      op.token,
      op.project_id,
    )
    if (!draft || !this.#eligible(draft)) throw unavailable()
    return draft
  }

  #advance(op: OperationRow, authorize: () => void, liveFiles?: ProjectFile[]): void {
    const dir = this.#projectDir(op.project_id)
    const state = readState(dir)
    const next = parseState(op.next)
    if (state === op.next) {
      // The public switch is already committed. Do not reauthorize or change visibility.
      if (next.manifest) this.#readPublicArtifact(op.project_id, next.revision, next.manifest)
      syncDirectory(dir)
      this.#transaction(() => this.#complete(op))
    } else {
      this.#checkState(op.project_id, op.expected)
      try {
        // A restart has no active Telegram turn, signal or fresh build. Never resume an
        // automatic switch unless the public state above proves it already committed.
        if (op.live_request && !liveFiles) throw unavailable()
        if (next.manifest) this.#stage(op, next.revision, liveFiles)
        try {
          authorize()
        } catch (error) {
          throw new ApprovalError("Three.js project permission denied before commit", {
            cause: error,
          })
        }
        this.#transaction(() => {
          if (op.draft_id) this.#pendingDraft(op)
          this.#checkState(op.project_id, op.expected)
          writeState(dir, op.next)
          this.#complete(op)
        })
      } catch (error) {
        if (error instanceof ApprovalError || (op.live_request && readState(dir) === op.expected))
          this.#discard(op)
        throw error
      }
    }
    this.#prunePublic(op.project_id)
  }

  #stage(op: OperationRow, next: number, liveFiles?: ProjectFile[]): void {
    let files = liveFiles
    if (!files) {
      const draft = this.#pendingDraft(op)
      files = readArtifact(join(this.options.drafts, draft.id), draft.manifest)
    }
    const manifest = makeManifest(files)
    if (digest(manifest) !== parseState(op.next).manifest)
      throw new Error("Three.js intent does not match artifact")
    const parent = this.#projectDir(op.project_id)
    ensureDirectory(parent)
    ensureDirectory(join(parent, "revisions"))
    const dir = this.#revisionDir(op.project_id, next)
    rmSync(dir, { recursive: true, force: true })
    writeArtifact(dir, manifest, files)
    if (op.live_request) {
      // The standalone display must not serve a canvas release after canvas withdrawal.
      writeFileSync(join(dir, "canvas-only"), "", { flag: "wx", flush: true })
      syncDirectory(dir)
    }
  }

  #latestIfFinal(project: ProjectRow): string | null {
    if (!project.latest) return null
    return (
      this.#get<{ next: string }>(
        `SELECT next FROM operations WHERE project_id=? AND next=?
         AND kind='publish' AND done=1 AND stage='final'`,
        project.id,
        project.latest,
      )?.next ?? null
    )
  }

  #complete(op: OperationRow): void {
    const project = this.#project(op.project_id)
    if (project.state !== op.expected || this.#operation(op.token).done)
      throw new Error("Three.js project receipt conflicts with stored revision")
    if (op.kind === "publish") {
      // Every publication moves the canvas. Only a displaced final becomes a rollback target.
      this.#run(
        "UPDATE projects SET state=?,previous=?,latest=? WHERE id=?",
        op.next,
        this.#latestIfFinal(project) ?? project.previous,
        op.next,
        op.project_id,
      )
    } else {
      this.#run("UPDATE projects SET state=? WHERE id=?", op.next, op.project_id)
    }
    const { latest, previous } = this.#project(op.project_id)
    this.#run(
      "DELETE FROM project_sources WHERE project_id=? AND state IS NOT ? AND state IS NOT ?",
      op.project_id,
      latest,
      previous,
    )
    this.#run("UPDATE operations SET done=1 WHERE token=?", op.token)
    // A delayed retry fork must not reuse the first live claim to create a second project.
    this.#run(
      `DELETE FROM operations WHERE project_id=? AND done=1 AND rowid NOT IN
       (SELECT rowid FROM operations WHERE project_id=? AND done=1
        ORDER BY (expected IS NULL AND live_request IS NOT NULL) DESC, rowid DESC LIMIT ?)`,
      op.project_id,
      op.project_id,
      retainedReceipts,
    )
  }

  #discard(op: OperationRow): void {
    this.#checkState(op.project_id, op.expected)
    this.#transaction(() => {
      this.#run("UPDATE drafts SET approved=0 WHERE id=?", op.draft_id)
      this.#run(
        "DELETE FROM project_sources WHERE project_id=? AND state=?",
        op.project_id,
        op.next,
      )
      this.#run("DELETE FROM operations WHERE token=? AND done=0", op.token)
      if (op.live_request && !op.expected) this.#deleteEmptyProjects("")
    })
    if (op.kind === "publish") {
      const path = op.expected
        ? this.#revisionDir(op.project_id, revision(op.next))
        : this.#projectDir(op.project_id)
      rmSync(path, { force: true, recursive: true })
    }
  }

  #projectDir(projectId: string): string {
    if (!threeProjectIdPattern.test(projectId)) throw new Error("Invalid Three.js project ID")
    return join(this.options.publicPath, projectId)
  }

  #revisionDir(projectId: string, revision: number): string {
    return join(this.#projectDir(projectId), "revisions", String(revision))
  }

  #readPublicArtifact(projectId: string, revision: number, manifest: string): ProjectFile[] {
    const dir = this.#revisionDir(projectId, revision)
    assertDirectory(this.#projectDir(projectId))
    assertDirectory(dirname(dir))
    return readArtifact(dir, manifest)
  }

  #checkState(projectId: string, expected: string | null): void {
    if (
      this.#project(projectId).state !== expected ||
      readState(this.#projectDir(projectId)) !== expected
    )
      throw new Error("Three.js public state does not match the publication record")
  }

  #url(projectId: string): string {
    return `https://${projectId}.${this.#baseDomain}/`
  }

  #requireCurrent(op: OperationRow): void {
    if (!op.done || this.#project(op.project_id).state !== op.next) throw unavailable()
    this.#checkState(op.project_id, op.next)
  }

  #publication(op: OperationRow) {
    this.#requireCurrent(op)
    if (!op.withdraw_token) throw new Error("Missing Three.js withdrawal token")
    return {
      url: op.canvas_id ? undefined : this.#url(op.project_id),
      ...(op.canvas_id && { canvasId: op.canvas_id }),
      projectId: op.project_id,
      withdrawToken: op.withdraw_token,
      boundMessageId: op.bound_message_id ?? undefined,
    }
  }

  #makeDraftRoom(owner: ProjectOwner, projectId: string): void {
    const drafts = this.#all<{ id: string }>(
      `SELECT d.id FROM drafts d JOIN projects p ON p.id=d.project_id WHERE p.user_id=?
       AND d.id NOT IN (SELECT draft_id FROM operations WHERE done=0 AND draft_id IS NOT NULL)
       ORDER BY d.created_at, d.rowid`,
      owner.userId,
    )
    const count = this.#count(
      "SELECT count(*) AS count FROM drafts d JOIN projects p ON p.id=d.project_id WHERE p.user_id=?",
      owner.userId,
    )
    if (count >= draftsPerCreator) {
      const oldest = drafts[0]
      if (!oldest) throw new Error("Three.js private draft limit reached")
      this.#run("DELETE FROM drafts WHERE id=?", oldest.id)
      this.#deleteEmptyProjects(projectId)
    }
    if (this.#count("SELECT count(*) AS count FROM drafts") >= totalDrafts)
      throw new Error("Three.js private draft limit reached")
  }

  #pruneDrafts(): void {
    this.#transaction(() => {
      this.#run(
        `DELETE FROM drafts WHERE created_at<=? AND id NOT IN
         (SELECT draft_id FROM operations WHERE done=0 AND draft_id IS NOT NULL)`,
        Date.now() - draftLifetime,
      )
      this.#deleteEmptyProjects("")
    })
  }

  #deleteEmptyProjects(except: string): void {
    this.#run(
      `DELETE FROM projects WHERE id<>? AND state IS NULL AND id NOT IN (SELECT project_id FROM drafts)
       AND id NOT IN (SELECT project_id FROM operations WHERE done=0)`,
      except,
    )
  }

  #pruneDraftFiles(): void {
    const ids = new Set(this.#all<{ id: string }>("SELECT id FROM drafts").map(({ id }) => id))
    for (const entry of readdirSync(this.options.drafts)) {
      if (threeProjectIdPattern.test(entry) && !ids.has(entry))
        rmSync(join(this.options.drafts, entry), { recursive: true, force: true })
    }
  }

  #pruneOrphanPublic(): void {
    for (const id of readdirSync(this.options.publicPath)) {
      if (!threeProjectIdPattern.test(id)) continue
      const project = this.#get<ProjectRow>("SELECT * FROM projects WHERE id=?", id)
      if (project?.state || this.#get("SELECT 1 FROM operations WHERE project_id=? AND done=0", id))
        continue
      const dir = this.#projectDir(id)
      if (readState(dir) !== null) throw new Error("Untracked Three.js public state; do not modify")
      rmSync(dir, { force: true, recursive: true })
    }
  }

  #prunePublic(projectId: string): void {
    const project = this.#project(projectId)
    this.#checkState(projectId, project.state)
    const pending = this.#get<OperationRow>(
      "SELECT * FROM operations WHERE project_id=? AND done=0",
      projectId,
    )
    // The preceding final can outlive its operation receipt. Keep its files by project state.
    const keep = new Set(
      [project.latest, project.previous, pending?.next ?? null].map((state) =>
        String(revision(state)),
      ),
    )
    const dir = this.#projectDir(projectId)
    const revisions = join(dir, "revisions")
    assertDirectory(revisions)
    for (const entry of readdirSync(revisions)) {
      if (/^[1-9][0-9]*$/u.test(entry) && !keep.has(entry))
        rmSync(join(revisions, entry), { recursive: true, force: true })
    }
    for (const entry of readdirSync(dir)) {
      if (/^\.state-[a-f0-9]{32}$/u.test(entry)) rmSync(join(dir, entry), { force: true })
    }
  }
}
