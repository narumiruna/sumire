import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { type ProjectArtifact, threeProjectLimits } from "@narumitw/sumire-three-projects/types"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { admitCanvas, resolveCanvas } from "../src/agent/durable/canvas-target.js"
import type { PendingResponse } from "../src/agent/durable/state.js"
import { type SceneOwner, SceneStore } from "../src/scenes/store.js"
import { ThreeProjectStore } from "../src/three-projects/store.js"
import type { ProjectTarget } from "../src/three-projects/types.js"

const fault = vi.hoisted(() => ({ at: "" }))
vi.mock("@narumitw/sumire-three-projects/artifacts", async (load) => {
  const actual = await load<typeof import("@narumitw/sumire-three-projects/artifacts")>()
  return {
    ...actual,
    writeArtifact(...[dir, manifest, files]: Parameters<typeof actual.writeArtifact>) {
      if (fault.at === "staging" && dir.includes("/revisions/")) {
        actual.writeArtifact(dir, manifest, files.slice(0, 1))
        throw new Error("interrupted staging")
      }
      actual.writeArtifact(dir, manifest, files)
    },
    writeState(...args: Parameters<typeof actual.writeState>) {
      if (fault.at === "switch") throw new Error("interrupted before switch")
      actual.writeState(...args)
      if (fault.at === "receipt") throw new Error("interrupted after switch")
    },
  }
})

const owner = { userId: 123, chatId: 123 }
const other = { userId: 321, chatId: 321 }
const authorize = () => {}
const fixture = (label: string): ProjectArtifact => ({
  files: [
    { path: "index.html", bytes: Buffer.from(`<h1>${label}</h1>`) },
    { path: "assets/model.glb", bytes: Buffer.from(`fixture-${label}`) },
  ],
  desktop: Buffer.from(`desktop-${label}`),
  mobile: Buffer.from(`mobile-${label}`),
  browserVersion: "Fixture Chromium/159",
})

let root: string
let options: ConstructorParameters<typeof ThreeProjectStore>[0]
let store: ThreeProjectStore
let scenes: SceneStore
const actor = { ...owner, topicId: null }

function deliveredCanvas(messageId = 11, creator: SceneOwner = actor) {
  const canvas = scenes.openCanvas(creator, `canvas:${messageId}`)
  expect(scenes.claimCanvas(creator, canvas.id)).toBe(true)
  scenes.bindCanvas(creator, canvas.id, messageId)
  return canvas.id
}

function publishLive(
  canvas: string,
  target: ProjectTarget | undefined,
  requestId: string,
  stage: "checkpoint" | "final",
  artifact = fixture(requestId),
) {
  return store.publishCanvas(owner, target, requestId, artifact, canvas, scenes, authorize, stage)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sumire-three-store-"))
  options = {
    database: join(root, "private", "projects.sqlite"),
    drafts: join(root, "private", "drafts"),
    publicPath: join(root, "public"),
    baseDomain: "showcase.example",
  }
  store = new ThreeProjectStore(options)
  scenes = new SceneStore(join(root, "private", "scenes.sqlite"))
})

afterEach(() => {
  fault.at = ""
  vi.restoreAllMocks()
  scenes.close()
  store.close()
  rmSync(root, { force: true, recursive: true })
})

function restart() {
  store.close()
  store = new ThreeProjectStore(options)
}

function state(project: string) {
  const path = join(options.publicPath, project, "state.json")
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined
}

describe("live canvas selection", () => {
  const creator = { userId: owner.userId, chatId: -100, topicId: 42 }
  const editor = { userId: other.userId, topicId: creator.topicId }
  const reply = (messageId: number): PendingResponse => ({
    requestId: "edit",
    conversationId: 1 as PendingResponse["conversationId"],
    content: "Edit",
    delivery: { sourceMessageId: 100, groupSender: editor, mode: "default" },
    sceneAdmission: { ...editor, selection: { kind: "none" } },
    projectAdmission: { ...editor, liveCanvas: true, replyToBotMessageId: messageId },
  })
  const select = (pending: PendingResponse, chatId = creator.chatId) =>
    resolveCanvas(pending, chatId, store, scenes)

  it("checks the authenticated editor, exact receipt and scope before exposing even a blank canvas", () => {
    const id = deliveredCanvas(10, creator)
    const otherId = deliveredCanvas(11, creator)
    const pending = reply(10)
    const before = structuredClone(pending)
    expect(select(pending)).toEqual({ id, owner: creator })
    expect(pending).toEqual(before)
    expect(select(pending, -101)).toBeUndefined()
    expect(
      select({ ...pending, delivery: { ...pending.delivery, groupSender: undefined } }),
    ).toBeUndefined()
    expect(
      select({
        ...pending,
        delivery: { ...pending.delivery, groupSender: { ...editor, userId: 777 } },
      }),
    ).toBeUndefined()
    expect(select({ ...pending, canvasId: otherId })).toBeUndefined()
    const conflict = { ...pending, replyCanvasId: otherId }
    expect(select(conflict)).toBeUndefined()
    admitCanvas(conflict, creator.chatId, store, scenes)
    expect(select(conflict)).toBeUndefined()
    expect(select({ ...pending, openingCanvas: true })).toBeUndefined()
    expect(select({ ...pending, sceneAdmission: undefined })).toBeUndefined()
    const pasted = {
      ...pending,
      content: `https://showcase.example/three/${id}`,
      projectAdmission: { ...editor, liveCanvas: true as const },
    }
    expect(select(pasted)).toBeUndefined()
    expect(select({ ...pasted, canvasId: id })).toBeUndefined()
    const sending = scenes.openCanvas(creator, "sending")
    scenes.claimCanvas(creator, sending.id)
    expect(select({ ...reply(12), replyCanvasId: sending.id })).toBeUndefined()
    expect(scenes.canvasByMessage({ ...creator, ...editor }, 10)).toBeUndefined()
    expect(scenes.canvasDelivery({ ...creator, ...editor }, id)).toBeUndefined()
    admitCanvas(pending, creator.chatId, store, scenes)
    expect(pending.replyCanvasId).toBe(id)
    scenes.unpublish(creator, id, "withdraw")
    expect(select(pending)).toBeUndefined()
  })

  it("shares only a published canvas notice, never a preview, standalone notice or withdrawal right", () => {
    const id = deliveredCanvas(10, creator)
    const draft = store.save(creator, undefined, "legacy", fixture("one"), undefined, id)
    const token = store.bindPreview(creator, draft.id, 11, [12])
    const receipt = store.confirm(creator, token, 11, authorize)
    store.bindPublication(creator, draft.projectId, receipt.withdrawToken, 13)
    const standalone = store.save(creator, undefined, "standalone", fixture("two"))
    const standaloneToken = store.bindPreview(creator, standalone.id, 14)
    const standaloneReceipt = store.confirm(creator, standaloneToken, 14, authorize)
    store.bindPublication(creator, standalone.projectId, standaloneReceipt.withdrawToken, 15)
    restart()
    for (const message of [11, 12, 14, 15]) expect(select(reply(message))).toBeUndefined()
    expect(select(reply(13))).toEqual({ id, owner: creator })
    expect(() =>
      store.withdraw({ ...creator, ...editor }, receipt.withdrawToken, 13, authorize),
    ).toThrow()
    store.withdraw(creator, receipt.withdrawToken, 13, authorize)
    expect(select(reply(13))).toBeUndefined()
    expect(select(reply(10))).toBeUndefined()
  })
})

describe("Three.js project storage", () => {
  it("retains live and standalone projects past the former creator and installation limits", () => {
    const releases = Array.from({ length: 33 }, (_, i) => {
      const canvas = deliveredCanvas(i + 1)
      const target = publishLive(canvas, undefined, `project:${i}`, "final")
      return { canvas, target }
    })
    const draft = store.save(owner, undefined, "standalone", fixture("standalone"))
    const token = store.bindPreview(owner, draft.id, 100)
    store.confirm(owner, token, 100, authorize)

    restart()
    for (const { canvas, target } of releases)
      expect(store.activeCanvasRelease(actor, canvas)).toMatchObject(target)
    expect(store.target(owner, 100)).toEqual({ projectId: draft.projectId, revision: 1 })
  })

  it("publishes only fresh bytes, binds the canvas for edits, and verifies the current release on replay", () => {
    const canvas = deliveredCanvas()
    const draft = store.save(owner, undefined, "first", fixture("private"), undefined, canvas)
    const token = store.bindPreview(owner, draft.id, 10)
    const target = store.target(owner, 10)
    const publish = () =>
      store.publishCanvas(owner, target, "first", fixture("live"), canvas, scenes, authorize)
    const first = publish()
    expect(first).toEqual({ projectId: draft.projectId, revision: 1 })
    expect(store.target(owner, 11)).toEqual(first)
    expect(store.publicPath).toBe(options.publicPath)
    expect(store.activeCanvasRelease(actor, canvas)).toEqual({
      ...first,
      manifest: state(first.projectId).manifest,
    })
    const dir = join(store.publicPath, first.projectId, "revisions", "1")
    expect(existsSync(join(dir, "canvas-only"))).toBe(true)
    expect(readFileSync(join(dir, "files", "index.html"))).toEqual(fixture("live").files[0]?.bytes)
    expect(() => store.confirm(owner, token, 10, authorize)).toThrow()
    restart()
    expect(publish()).toEqual(first)
    expect(() =>
      store.publishCanvas(owner, first, "first", fixture("different"), canvas, scenes, authorize),
    ).toThrow()
    expect(() =>
      store.publishCanvas(
        owner,
        first,
        "different-canvas",
        fixture("edit"),
        deliveredCanvas(12),
        scenes,
        authorize,
      ),
    ).toThrow()
    const second = store.publishCanvas(
      owner,
      first,
      "second",
      fixture("edit"),
      canvas,
      scenes,
      authorize,
    )
    expect(second).toEqual({ ...first, revision: 2 })
    expect(store.previous(owner, second)).toEqual(fixture("live").files)
    expect(() => publish()).toThrow()
    expect(() =>
      store.publishCanvas(owner, first, "stale", fixture("bad"), canvas, scenes, authorize),
    ).toThrow()
    expect(store.activeCanvasRelease(actor, canvas)).toMatchObject(second)
    expect(store.canvasReceipt(owner, "first", canvas, "final")).toBeUndefined()
    expect(store.canvasReceipt(owner, "second", canvas, "final")).toEqual(second)
    expect(store.activeCanvasRelease({ ...actor, userId: 222 }, canvas)).toBeUndefined()
    writeFileSync(
      join(store.publicPath, first.projectId, "state.json"),
      JSON.stringify({ revision: 3, manifest: null }),
    )
    expect(store.activeCanvasRelease(actor, canvas)).toBeUndefined()
    expect(store.canvasReceipt(owner, "second", canvas, "final")).toBeUndefined()
  })

  it("falls back to verified published text, never arbitrary files, binary assets or another revision", () => {
    const canvas = deliveredCanvas()
    const first = publishLive(canvas, undefined, "old", "final")
    const read = (input = {}) => store.readCanvasProject(actor, canvas, scenes, input)
    expect(read()).toMatchObject({
      tree: "published",
      revision: 1,
      stage: "final",
      projectPath: null,
      files: [{ path: "index.html" }, { path: "assets/model.glb" }],
    })
    expect(read({ path: "index.html" })).toMatchObject({ file: { content: "<h1>old</h1>" } })
    for (const input of [
      { path: "../state.json" },
      { path: "assets/model.glb" },
      { tree: "source" },
      { revision: 2 },
    ])
      expect(read(input)).toHaveProperty("error")
    expect(store.readCanvasProject({ ...actor, userId: 321 }, canvas, scenes, {})).toBeUndefined()
    writeFileSync(
      join(store.publicPath, first.projectId, "revisions", "1", "files", "index.html"),
      "<h1>new</h1>",
    )
    expect(() => read({ path: "index.html" })).toThrow(/integrity/u)
  })

  it("retains private source only for current and rollback revisions and paginates without splitting UTF-8", () => {
    const canvas = deliveredCanvas()
    const content = `${"a".repeat(16383)}光`
    const source = {
      projectPath: "demo",
      files: [
        { path: "index.html", content },
        ...Array.from({ length: 32 }, (_, i) => ({
          path: `src/${i}.js`,
          content: "// source only",
        })),
      ],
    }
    const publish = (
      target: ProjectTarget | undefined,
      label: string,
      stage: "checkpoint" | "final",
    ) =>
      store.publishCanvas(
        owner,
        target,
        label,
        fixture(label),
        canvas,
        scenes,
        authorize,
        stage,
        source,
      )
    const first = publish(undefined, "A", "final")
    const checkpoint = publish(first, "B", "checkpoint")
    publish(checkpoint, "C", "final")
    restart()
    const read = (input = {}) => store.readCanvasProject(actor, canvas, scenes, input)
    expect(read()).toMatchObject({ tree: "source", revision: 3, nextOffset: 32 })
    expect(read({ offset: 32 })).toMatchObject({ files: [{ path: "src/31.js" }] })
    expect(read({ path: "index.html" })).toMatchObject({
      file: { content: "a".repeat(16383) },
      nextOffset: 16383,
    })
    expect(read({ path: "index.html", offset: 16383 })).toMatchObject({ file: { content: "光" } })
    expect(read({ path: "index.html", offset: 16384 })).toHaveProperty("error")
    expect(read({ tree: "published", path: "src/0.js" })).toHaveProperty("error")
    const db = new DatabaseSync(options.database, { readOnly: true })
    try {
      expect(
        db
          .prepare("SELECT state FROM project_sources ORDER BY state")
          .all()
          .map((row) => JSON.parse(String(row.state)).revision),
      ).toEqual([1, 3])
    } finally {
      db.close()
    }
  })

  it("keeps a checkpoint-only project bound without making checkpoints rollback targets", () => {
    const canvas = deliveredCanvas()
    const first = publishLive(canvas, undefined, "request:checkpoint:1", "checkpoint")
    expect(store.previous(owner, first)).toBeUndefined()
    expect(store.canvasForProject(owner, first.projectId)).toBe(canvas)
    expect(store.targetForCanvas(owner, canvas)).toEqual(first)
    expect(store.target(owner, 11)).toEqual(first)
    const second = publishLive(canvas, first, "request:checkpoint:2", "checkpoint")
    expect(second).toEqual({ ...first, revision: 2 })
    expect(store.previous(owner, second)).toBeUndefined()
    const revisions = join(store.publicPath, first.projectId, "revisions")
    expect(readdirSync(revisions)).toEqual(["2"])
    expect(existsSync(join(revisions, "2", "canvas-only"))).toBe(true)
    const final = publishLive(canvas, second, "request:final", "final")
    expect(final).toEqual({ ...first, revision: 3 })
    expect(store.previous(owner, final)).toBeUndefined()
    expect(readdirSync(revisions)).toEqual(["3"])
    expect(store.activeCanvasRelease(actor, canvas)).toMatchObject(final)
  })

  it("replays only the matching retry fork, stage and bytes, never a stale operation", () => {
    const canvas = deliveredCanvas()
    const fork = deliveredCanvas(12)
    const publish = () => publishLive(canvas, undefined, "retry", "checkpoint")
    const first = publish()
    restart()
    expect(publish()).toEqual(first)
    expect(() => publishLive(canvas, undefined, "retry", "final")).toThrow()
    expect(() => publishLive(canvas, undefined, "retry", "checkpoint", fixture("other"))).toThrow()
    expect(() => publishLive(fork, undefined, "retry", "checkpoint")).toThrow()
    expect(store.targetForCanvas(owner, fork)).toBeUndefined()
    expect(store.canvasReceipt(owner, "retry", canvas, "checkpoint")).toEqual(first)
    expect(store.canvasReceipt(owner, "retry", canvas, "final")).toBeUndefined()
    expect(store.canvasReceipt(owner, "retry", fork, "checkpoint")).toBeUndefined()
    expect(store.canvasReceipt(owner, "other", canvas, "checkpoint")).toBeUndefined()
    const final = publishLive(canvas, first, "done", "final")
    expect(publishLive(canvas, first, "done", "final")).toEqual(final)
    expect(publish).toThrow()
    expect(store.canvasReceipt(owner, "retry", canvas, "checkpoint")).toBeUndefined()
    expect(store.targetForCanvas(owner, canvas)).toEqual(final)
  })

  it("reads live receipts only for the publishing user, chat and topic", () => {
    const creator = { ...owner, chatId: -100, topicId: 12 }
    const canvas = deliveredCanvas(11, creator)
    const first = store.publishCanvas(
      creator,
      undefined,
      "one",
      fixture("live"),
      canvas,
      scenes,
      authorize,
      "checkpoint",
    )
    expect(store.canvasReceipt(creator, "one", canvas, "checkpoint")).toEqual(first)
    for (const foreign of [
      { ...creator, userId: 999 },
      { ...creator, chatId: -101 },
      { ...creator, topicId: 13 },
    ]) {
      expect(store.canvasReceipt(foreign, "one", canvas, "checkpoint")).toBeUndefined()
    }
  })

  it("migrates pre-stage operations as final and keeps their artifacts through recovery", () => {
    const canvas = deliveredCanvas()
    const first = store.publishCanvas(
      owner,
      undefined,
      "old",
      fixture("old"),
      canvas,
      scenes,
      authorize,
    )
    const db = new DatabaseSync(options.database)
    try {
      db.exec("ALTER TABLE operations DROP COLUMN stage")
    } finally {
      db.close()
    }
    restart()
    restart()
    expect(store.canvasReceipt(owner, "old", canvas, "final")).toEqual(first)
    expect(() => publishLive(canvas, undefined, "old", "checkpoint")).toThrow()
    const next = publishLive(canvas, first, "edit", "checkpoint")
    restart()
    store.recover(authorize)
    expect(store.previous(owner, next)).toEqual(fixture("old").files)
  })

  it.each(["checkpoint", "final"] as const)(
    "retains the preceding final through two checkpoints and rolls back from a %s",
    (stage) => {
      const canvas = deliveredCanvas()
      const a = publishLive(canvas, undefined, "A", "final")
      const original = state(a.projectId).manifest
      const b = publishLive(canvas, a, "B", "checkpoint")
      fault.at = "receipt"
      expect(() => publishLive(canvas, b, "C", "checkpoint")).toThrow(/after switch/u)
      expect(store.canvasReceipt(owner, "B", canvas, "checkpoint")).toBeUndefined()
      expect(store.canvasReceipt(owner, "C", canvas, "checkpoint")).toBeUndefined()
      fault.at = ""
      restart()
      store.recover(authorize)
      const c = publishLive(canvas, b, "C", "checkpoint")
      expect(c).toEqual({ ...a, revision: 3 })
      const current = stage === "final" ? publishLive(canvas, c, "D", stage) : c
      const revisions = join(store.publicPath, a.projectId, "revisions")
      expect(readdirSync(revisions).sort()).toEqual(["1", String(current.revision)])
      restart()
      store.recover(authorize)
      expect(store.targetForCanvas(owner, canvas)).toEqual(current)
      const files = store.previous(owner, current)
      expect(files).toEqual(fixture("A").files)
      if (!files) throw new Error("Missing rollback artifact")
      const restored = publishLive(canvas, current, "restore", "final", { ...fixture("A"), files })
      expect(restored).toEqual({ ...a, revision: current.revision + 1 })
      expect(state(a.projectId).manifest).toBe(original)
      expect(store.previous(owner, restored)).toEqual(fixture(stage === "final" ? "D" : "A").files)
      expect(readdirSync(revisions).sort()).toEqual(stage === "final" ? ["4", "5"] : ["1", "4"])
    },
  )

  it("keeps a first retry claim and the rollback artifact beyond the recent receipt limit", () => {
    const canvas = deliveredCanvas()
    const first = publishLive(canvas, undefined, "retry", "checkpoint")
    let current = publishLive(canvas, first, "release", "final")
    for (let i = 0; i < 32; i++) current = publishLive(canvas, current, `edit:${i}`, "checkpoint")
    restart()
    store.recover(authorize)
    const fork = deliveredCanvas(12)
    expect(() => publishLive(fork, undefined, "retry", "final")).toThrow()
    expect(store.targetForCanvas(owner, fork)).toBeUndefined()
    expect(store.previous(owner, current)).toEqual(fixture("release").files)
    expect(readdirSync(join(store.publicPath, first.projectId, "revisions")).sort()).toEqual([
      "2",
      "34",
    ])
  })

  it("keeps the last checkpoint and rollback release when a final is aborted or withdrawn", () => {
    const canvas = deliveredCanvas()
    const first = publishLive(canvas, undefined, "A", "final")
    const current = publishLive(canvas, first, "B", "checkpoint")
    const controller = new AbortController()
    const check = vi
      .fn()
      .mockImplementationOnce(authorize)
      .mockImplementationOnce(() => {
        controller.abort()
        controller.signal.throwIfAborted()
      })
    const publish = () =>
      store.publishCanvas(owner, current, "C", fixture("C"), canvas, scenes, check)
    expect(publish).toThrow(/before commit/u)
    restart()
    store.recover(authorize)
    expect(store.canvasReceipt(owner, "C", canvas, "final")).toBeUndefined()
    expect(store.canvasReceipt(owner, "B", canvas, "checkpoint")).toEqual(current)
    expect(store.previous(owner, current)).toEqual(fixture("A").files)
    expect(readdirSync(join(store.publicPath, first.projectId, "revisions")).sort()).toEqual([
      "1",
      "2",
    ])
    scenes.unpublish(actor, canvas, "withdraw")
    expect(publish).toThrow()
    expect(() => publishLive(canvas, first, "B", "checkpoint")).toThrow()
    expect(scenes.publicCanvas(canvas)).toBeUndefined()
    expect(store.target(owner, 11)).toEqual(current)
  })

  it("requires a delivered, publicly visible owner canvas and checks it again at the switch", () => {
    const canvas = scenes.openCanvas(actor, "sending").id
    const publish = (check = authorize) =>
      store.publishCanvas(owner, undefined, "first", fixture("live"), canvas, scenes, check)
    expect(() => publish()).toThrow()
    scenes.claimCanvas(actor, canvas)
    expect(() => publish()).toThrow()
    scenes.bindCanvas(actor, canvas, 11)
    expect(() =>
      store.publishCanvas(other, undefined, "first", fixture("live"), canvas, scenes, authorize),
    ).toThrow()
    const revoke = vi
      .fn()
      .mockImplementationOnce(authorize)
      .mockImplementationOnce(() => {
        scenes.unpublish(actor, canvas, "withdraw")
      })
    expect(() => publish(revoke)).toThrow(/before commit/u)
    expect(revoke).toHaveBeenCalledTimes(2)
    expect(() => publish()).toThrow()
    expect(store.activeCanvasRelease(actor, canvas)).toBeUndefined()
    expect(store.boundProjectId(owner, 11)).toBeUndefined()
  })

  it.each(["staging", "switch"])(
    "keeps the previous canvas release and allows retry after %s failure",
    (phase) => {
      const canvas = deliveredCanvas()
      const publish = (key: string) =>
        store.publishCanvas(
          owner,
          store.target(owner, 11),
          key,
          fixture(key),
          canvas,
          scenes,
          authorize,
        )
      fault.at = phase
      expect(() => publish("first")).toThrow(/interrupted/u)
      expect(store.boundProjectId(owner, 11)).toBeUndefined()
      fault.at = ""
      const first = publish("first")
      const release = store.activeCanvasRelease(actor, canvas)
      fault.at = phase
      expect(() => publish("failed")).toThrow(/interrupted/u)
      expect(store.activeCanvasRelease(actor, canvas)).toEqual(release)
      fault.at = ""
      restart()
      store.recover(authorize)
      expect(store.activeCanvasRelease(actor, canvas)).toEqual(release)
      expect(publish("retry")).toEqual({ ...first, revision: 2 })
    },
  )

  it.each(["checkpoint", "final"] as const)(
    "discards an interrupted %s before the switch but recovers a committed switch exactly once",
    (stage) => {
      const canvas = deliveredCanvas()
      const publish = () => publishLive(canvas, undefined, "request", stage)
      const receipt = () => store.canvasReceipt(owner, "request", canvas, stage)
      const db = new DatabaseSync(options.database)
      try {
        db.exec(
          "CREATE TRIGGER stop_discard BEFORE DELETE ON operations BEGIN SELECT raise(ABORT, 'process stopped'); END;",
        )
        fault.at = "switch"
        expect(() => publish()).toThrow(/process stopped/u)
        expect(receipt()).toBeUndefined()
        db.exec("DROP TRIGGER stop_discard")
      } finally {
        db.close()
      }
      fault.at = ""
      restart()
      store.recover(authorize)
      expect(store.activeCanvasRelease(actor, canvas)).toBeUndefined()
      expect(store.boundProjectId(owner, 11)).toBeUndefined()
      expect(receipt()).toBeUndefined()
      fault.at = "receipt"
      expect(() => publish()).toThrow(/after switch/u)
      expect(store.activeCanvasRelease(actor, canvas)).toBeUndefined()
      expect(receipt()).toBeUndefined()
      fault.at = ""
      restart()
      expect(receipt()).toBeUndefined()
      const policy = vi.fn()
      store.recover(policy)
      expect(policy).not.toHaveBeenCalled()
      expect(store.activeCanvasRelease(actor, canvas)).toMatchObject({ revision: 1 })
      expect(receipt()).toEqual(store.target(owner, 11))
      expect(publish()).toEqual(store.target(owner, 11))
      expect(store.activeCanvasRelease(actor, canvas)?.revision).toBe(1)
    },
  )

  it("binds immutable approvals to the private owner, original message and start revision", () => {
    const first = store.save(owner, undefined, "request-one", fixture("first"))
    expect(store.save(owner, undefined, "request-one", fixture("replay"))).toEqual(first)
    expect(store.preview(owner, first.id)?.desktop).toEqual(fixture("first").desktop)
    expect(store.preview(other, first.id)).toBeUndefined()
    expect(store.target(owner, 11)).toBeUndefined()
    expect(() => store.bindPreview(other, first.id, 11)).toThrow()
    expect(() => store.bindPreview({ ...owner, chatId: -123 }, first.id, 11)).toThrow()
    const token = store.bindPreview(owner, first.id, 11)
    expect(store.bindPreview(owner, first.id, 11)).toBe(token)
    expect(store.preview(owner, first.id)?.messageId).toBe(11)
    expect(() => store.bindPreview(owner, first.id, 12)).toThrow()
    expect(() => store.confirm(other, token, 11, authorize)).toThrow()
    expect(() => store.confirm(owner, token, 12, authorize)).toThrow()
    expect(() => store.confirm(owner, "0".repeat(32), 11, authorize)).toThrow()
    expect(store.target(other, 11)).toBeUndefined()
    const target = { projectId: first.projectId, revision: 0 }
    expect(store.target(owner, 11)).toEqual(target)
    const competing = store.save(owner, target, "competing", fixture("not-current"))
    expect(() => store.bindPreview(owner, competing.id, 11)).toThrow()
    const competingToken = store.bindPreview(owner, competing.id, 21)
    expect(state(first.projectId)).toBeUndefined()
    const publication = store.confirm(owner, token, 11, authorize)
    expect(publication.url).toBe(`https://${first.projectId}.showcase.example/`)
    expect(store.target(owner, 11)).toEqual({ ...target, revision: 1 })
    expect(store.preview(owner, competing.id)).toBeUndefined()
    expect(() => store.confirm(owner, competingToken, 21, authorize)).toThrow(/revision/u)
    expect(() => store.save(owner, target, "another-stale", fixture("stale"))).toThrow(/revision/u)
    restart()
    expect(store.confirm(owner, token, 11, authorize)).toEqual(publication)
  })

  it("does not replace a bound or cancelled preview through a stale retry", () => {
    const retry = "retry:first"
    const first = store.save(owner, undefined, "attempt", fixture("first"), retry)
    const token = store.bindPreview(owner, first.id, 77)
    restart()
    expect(() => store.save(owner, undefined, "late", fixture("changed"), retry)).toThrow()
    expect(store.preview(owner, first.id)?.desktop).toEqual(fixture("first").desktop)
    expect(store.confirm(owner, token, 77, authorize).projectId).toBe(first.projectId)
    const cancelled = store.save(owner, undefined, "attempt", fixture("cancelled"), "retry:second")
    store.invalidateChat(owner.chatId)
    expect(() => store.save(owner, undefined, "late", fixture("changed"), "retry:second")).toThrow()
    expect(store.preview(owner, cancelled.id)).toBeUndefined()
  })

  it("opens a pre-topic database without losing private projects or pending approvals", () => {
    const draft = store.save(owner, undefined, "legacy", fixture("private"))
    const token = store.bindPreview(owner, draft.id, 77)
    store.close()
    const db = new DatabaseSync(options.database)
    db.exec(`
      ALTER TABLE projects DROP COLUMN topic_id;
      ALTER TABLE drafts DROP COLUMN canvas_id;
      DROP INDEX release_canvas;
      ALTER TABLE operations DROP COLUMN canvas_id;
    `)
    db.close()
    store = new ThreeProjectStore(options)
    expect(store.target(owner, 77)?.projectId).toBe(draft.projectId)
    expect(store.confirm(owner, token, 77, authorize).projectId).toBe(draft.projectId)
  })

  it("links only the confirmed version's canvas, independently of draft retention", () => {
    const actor = { ...owner, chatId: -100, topicId: 12 }
    const canvas = "a".repeat(32)
    const replacement = "b".repeat(32)
    const first = store.save(actor, undefined, "new", fixture("one"), undefined, canvas)
    const { projectId } = first
    expect(() =>
      store.save(actor, undefined, "new", fixture("one"), undefined, replacement),
    ).toThrow()
    const token = store.bindPreview(actor, first.id, 11)
    expect(store.canvasForProject(actor, projectId)).toBe(canvas)
    expect(store.activeCanvasRelease(actor, canvas)).toBeUndefined()
    expect(store.confirm(actor, token, 11, authorize)).toMatchObject({
      canvasId: canvas,
      url: undefined,
    })
    const second = store.save(
      actor,
      store.target(actor, 11),
      "edit",
      fixture("two"),
      undefined,
      replacement,
    )
    const next = store.bindPreview(actor, second.id, 12)
    expect(store.canvasForProject(actor, projectId)).toBe(canvas)
    expect(store.activeCanvasRelease(actor, canvas)).toMatchObject({ projectId, revision: 1 })
    expect(store.canvasReceipt(actor, "new", canvas, "final")).toBeUndefined()
    expect(store.activeCanvasRelease(actor, replacement)).toBeUndefined()
    const publication = store.confirm(actor, next, 12, authorize)
    expect(store.activeCanvasRelease(actor, canvas)).toBeUndefined()
    store.bindPublication(actor, projectId, publication.withdrawToken, 13)
    for (let n = 0; n < 4; n++) store.save(actor, undefined, `other-${n}`, fixture("other"))
    restart()
    expect(store.canvasForProject(actor, projectId)).toBe(replacement)
    expect(store.activeCanvasRelease(actor, replacement)).toMatchObject({ projectId, revision: 2 })
    for (const foreign of [
      { ...actor, userId: 999 },
      { ...actor, chatId: -101 },
      { ...actor, topicId: 13 },
    ]) {
      expect(store.canvasForProject(foreign, projectId)).toBeUndefined()
      expect(store.activeCanvasRelease(foreign, replacement)).toBeUndefined()
    }
    store.withdraw(actor, publication.withdrawToken, 13, authorize)
    expect(store.activeCanvasRelease(actor, replacement)).toBeUndefined()
    expect(store.canvasForProject(actor, projectId)).toBe(replacement)
    const restored = store.save(
      actor,
      store.target(actor, 13),
      "restore",
      fixture("three"),
      undefined,
      replacement,
    )
    store.confirm(actor, store.bindPreview(actor, restored.id, 14), 14, authorize)
    expect(store.activeCanvasRelease(actor, replacement)).toMatchObject({ projectId, revision: 4 })
  })

  it("binds group builds, receipts and recovery to one creator, chat and topic", () => {
    const creator = { ...owner, chatId: -100, topicId: 12 }
    const draft = store.save(creator, undefined, "group", fixture("group"))
    const token = store.bindPreview(creator, draft.id, 11, [9, 10])
    expect(store.target(creator, 9)).toEqual(store.target(creator, 11))
    expect(() => store.confirm(creator, token, 9, authorize)).toThrow()
    fault.at = "switch"
    expect(() => store.confirm(creator, token, 11, authorize)).toThrow(/interrupted/u)
    fault.at = ""
    restart()
    const policy = vi.fn()
    store.recover(policy)
    expect(policy).toHaveBeenCalledExactlyOnceWith(creator)
    const publication = store.confirm(creator, token, 11, authorize)
    store.bindPublication(creator, draft.projectId, publication.withdrawToken, 12)
    const target = { projectId: draft.projectId, revision: 1 }
    for (const foreign of [
      { ...creator, userId: 999 },
      { ...creator, chatId: -101 },
      { ...creator, topicId: 13 },
      { userId: creator.userId, chatId: creator.chatId },
      owner,
    ]) {
      expect(store.target(foreign, 12)).toBeUndefined()
      expect(() => store.target(foreign, target.projectId)).toThrow()
      expect(() => store.previous(foreign, target)).toThrow()
      expect(() => store.save(foreign, target, "edit", fixture("foreign"))).toThrow()
      expect(() => store.confirm(foreign, token, 11, authorize)).toThrow()
      expect(() => store.withdraw(foreign, publication.withdrawToken, 12, authorize)).toThrow()
    }
    expect(store.target(creator, 12)).toEqual(target)
    store.withdraw(creator, publication.withdrawToken, 12, authorize)
    expect(store.previous(creator, { ...target, revision: 2 })).toEqual(fixture("group").files)
    expect(() =>
      store.withdraw({ ...creator, topicId: 13 }, publication.withdrawToken, 12, authorize),
    ).toThrow()
  })

  it("cancels only pending approvals in the target chat, across its topics and creators", () => {
    const owners = [owner, { ...owner, chatId: -100 }, { ...other, chatId: -100, topicId: 9 }]
    const approvals = owners.map((actor, index) => {
      const draft = store.save(actor, undefined, "shared-id", fixture("preview"))
      const token = store.bindPreview(actor, draft.id, 11 + index)
      return () => store.confirm(actor, token, 11 + index, authorize)
    })
    store.invalidateChat(-100)
    expect(approvals[1]).toThrow()
    expect(approvals[2]).toThrow()
    expect(approvals[0]).not.toThrow()
  })

  it("checks policy twice, expires approvals, and cancels before the public switch", () => {
    const started = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(started)
    const expired = store.save(owner, undefined, "expired", fixture("expired"))
    const oldToken = store.bindPreview(owner, expired.id, 11)
    clock.mockReturnValue(started + 30 * 60 * 1000)
    expect(store.preview(owner, expired.id)).toBeUndefined()
    expect(() => store.bindPreview(owner, expired.id, 11)).toThrow()
    expect(() => store.confirm(owner, oldToken, 11, authorize)).toThrow()
    expect(state(expired.projectId)).toBeUndefined()
    const denied = store.save(owner, undefined, "denied", fixture("denied"))
    const deniedToken = store.bindPreview(owner, denied.id, 12)
    const policy = vi
      .fn()
      .mockImplementationOnce(authorize)
      .mockImplementationOnce(() => {
        throw new Error("revoked")
      })
    expect(() => store.confirm(owner, deniedToken, 12, policy)).toThrow(/before commit/u)
    expect(policy).toHaveBeenCalledTimes(2)
    expect(state(denied.projectId)).toBeUndefined()
    store.recover(authorize)
    expect(state(denied.projectId)).toBeUndefined()
    const canceled = store.save(owner, undefined, "canceled", fixture("canceled"))
    const canceledToken = store.bindPreview(owner, canceled.id, 13)
    const cancelDuringCheck = vi
      .fn()
      .mockImplementationOnce(authorize)
      .mockImplementationOnce(() => {
        store.invalidateChat(owner.chatId)
      })
    expect(() => store.confirm(owner, canceledToken, 13, cancelDuringCheck)).toThrow()
    expect(state(canceled.projectId)).toBeUndefined()
    expect(() => store.bindPreview(owner, canceled.id, 13)).toThrow()
  })

  it("keeps one previous release, advances the pinned generation on withdrawal and permits a new preview", () => {
    const first = store.save(owner, undefined, "first", fixture("first"))
    const token1 = store.bindPreview(owner, first.id, 11)
    const initial = store.confirm(owner, token1, 11, authorize)
    expect(() => store.withdraw(owner, initial.withdrawToken, 12, authorize)).toThrow()
    expect(() => store.bindPublication(owner, first.projectId, initial.withdrawToken, 11)).toThrow()
    store.bindPublication(owner, first.projectId, initial.withdrawToken, 12)
    expect(() => store.bindPublication(owner, first.projectId, initial.withdrawToken, 13)).toThrow()
    expect(store.confirm(owner, token1, 11, authorize).boundMessageId).toBe(12)
    let current = initial
    for (const version of [2, 3]) {
      const draft = store.save(
        owner,
        store.target(owner, 12),
        `request-${version}`,
        fixture(`ver-${version}`),
      )
      const token = store.bindPreview(owner, draft.id, 20 + version)
      current = store.confirm(owner, token, 20 + version, authorize)
      expect(current.url).toBe(initial.url)
    }
    const target = { projectId: first.projectId, revision: 3 }
    expect(store.previous(owner, target)).toEqual(fixture("ver-2").files)
    expect(() => store.previous(other, target)).toThrow()
    expect(readdirSync(join(options.publicPath, first.projectId, "revisions")).sort()).toEqual([
      "2",
      "3",
    ])
    expect(() => store.confirm(owner, token1, 11, authorize)).toThrow()
    expect(() => store.bindPublication(owner, first.projectId, initial.withdrawToken, 12)).toThrow()
    expect(() => store.withdraw(owner, initial.withdrawToken, 12, authorize)).toThrow()
    store.bindPublication(owner, first.projectId, current.withdrawToken, 25)
    expect(() => store.withdraw(owner, current.withdrawToken, 24, authorize)).toThrow()
    expect(store.withdraw(owner, current.withdrawToken, 25, authorize)).toEqual({
      url: initial.url,
    })
    expect(store.withdraw(owner, current.withdrawToken, 25, authorize)).toEqual({
      url: initial.url,
    })
    expect(state(first.projectId)).toEqual({ revision: 4, manifest: null })
    const withdrawn = { ...target, revision: 4 }
    expect(store.target(owner, 25)).toEqual(withdrawn)
    expect(store.previous(owner, withdrawn)).toEqual(fixture("ver-2").files)
    const restored = store.save(owner, withdrawn, "restore", fixture("ver-2"))
    const restoredToken = store.bindPreview(owner, restored.id, 26)
    expect(store.confirm(owner, restoredToken, 26, authorize).url).toBe(current.url)
    expect(state(first.projectId)?.revision).toBe(5)
    expect(store.previous(owner, { ...target, revision: 5 })).toEqual(fixture("ver-3").files)
    expect(() => store.withdraw(owner, current.withdrawToken, 25, authorize)).toThrow()
  })

  it("bounds drafts and rejects invalid, conflicting and oversized artifacts", () => {
    for (const path of [
      "../model.glb",
      "models//model.glb",
      "models/a%20b.glb",
      ".hidden/a.js",
      "unlisted.txt",
    ]) {
      expect(() =>
        store.save(owner, undefined, path, {
          ...fixture("bad"),
          files: [...fixture("bad").files, { path, bytes: Buffer.from("x") }],
        }),
      ).toThrow(/artifact entry/u)
    }
    expect(() =>
      store.save(owner, undefined, "case-conflict", {
        ...fixture("bad"),
        files: [...fixture("bad").files, { path: "Assets/other.glb", bytes: Buffer.from("x") }],
      }),
    ).toThrow(/Conflicting/u)
    expect(() =>
      store.save(owner, undefined, "oversize", {
        ...fixture("bad"),
        files: [{ path: "index.html", bytes: Buffer.alloc(threeProjectLimits.artifactBytes + 1) }],
      }),
    ).toThrow(/too large/u)
    expect(() =>
      store.save(owner, undefined, "preview", {
        ...fixture("bad"),
        mobile: Buffer.alloc(threeProjectLimits.previewBytes + 1),
      }),
    ).toThrow(/preview/u)
    const first = store.save(owner, undefined, "draft-one", fixture("first"))
    const token = store.bindPreview(owner, first.id, 11)
    for (const version of [2, 3, 4, 5])
      store.save(owner, undefined, `draft-${version}`, fixture(`ver-${version}`))
    expect(readdirSync(options.drafts)).toHaveLength(4)
    expect(store.preview(owner, first.id)).toBeUndefined()
    expect(() => store.confirm(owner, token, 11, authorize)).toThrow()
  })

  it("does not let publication substitute bytes that changed after preview", () => {
    const draft = store.save(owner, undefined, "request", fixture("first"))
    const token = store.bindPreview(owner, draft.id, 11)
    writeFileSync(join(options.drafts, draft.id, "files", "assets", "model.glb"), "fixture-other")
    expect(() => store.confirm(owner, token, 11, authorize)).toThrow(/integrity/u)
    expect(state(draft.projectId)).toBeUndefined()
  })

  it.each(["staging", "switch"])(
    "recovers an authorized interruption at %s without switching away from the previous release early",
    (phase) => {
      const first = store.save(owner, undefined, "first", fixture("first"))
      store.confirm(owner, store.bindPreview(owner, first.id, 11), 11, authorize)
      const active = state(first.projectId)
      const draft = store.save(owner, store.target(owner, 11), "second", fixture("second"))
      const token = store.bindPreview(owner, draft.id, 12)
      fault.at = phase
      expect(() => store.confirm(owner, token, 12, authorize)).toThrow(/interrupted/u)
      expect(state(draft.projectId)).toEqual(active)
      fault.at = ""
      restart()
      const auth = vi.fn()
      store.recover(auth)
      expect(auth).toHaveBeenCalledWith(owner)
      expect(state(draft.projectId)?.revision).toBe(2)
      expect(
        readFileSync(
          join(
            options.publicPath,
            draft.projectId,
            "revisions",
            "2",
            "files",
            "assets",
            "model.glb",
          ),
        ),
      ).toEqual(fixture("second").files[1]?.bytes)
      expect(store.confirm(owner, token, 12, authorize).projectId).toBe(draft.projectId)
    },
  )

  it("discards interrupted but uncommitted approvals when policy is revoked at restart", () => {
    const draft = store.save(owner, undefined, "request", fixture("first"))
    const token = store.bindPreview(owner, draft.id, 11)
    fault.at = "switch"
    expect(() => store.confirm(owner, token, 11, authorize)).toThrow(/interrupted/u)
    fault.at = ""
    restart()
    store.recover(() => {
      throw new Error("revoked")
    })
    expect(state(draft.projectId)).toBeUndefined()
    expect(() => store.confirm(owner, token, 11, authorize)).toThrow()
  })

  it("recovers a completed public switch when the private receipt transaction did not finish", () => {
    const canvas = "a".repeat(32)
    const actor = { ...owner, topicId: null }
    const draft = store.save(owner, undefined, "request", fixture("first"), undefined, canvas)
    const token = store.bindPreview(owner, draft.id, 11)
    const db = new DatabaseSync(options.database)
    try {
      db.exec(
        "CREATE TRIGGER receipt_failure BEFORE UPDATE OF state ON projects BEGIN SELECT raise(ABORT, 'receipt interrupted'); END;",
      )
      expect(() => store.confirm(owner, token, 11, authorize)).toThrow(/receipt interrupted/u)
      expect(state(draft.projectId)?.revision).toBe(1)
      expect(store.activeCanvasRelease(actor, canvas)).toBeUndefined()
      db.exec("DROP TRIGGER receipt_failure")
    } finally {
      db.close()
    }
    restart()
    const revoked = vi.fn(() => {
      throw new Error("revoked")
    })
    store.recover(revoked)
    expect(revoked).not.toHaveBeenCalled()
    expect(state(draft.projectId)?.revision).toBe(1)
    const retry = store.confirm(owner, token, 11, authorize)
    expect(store.activeCanvasRelease(actor, canvas)).toMatchObject({
      projectId: retry.projectId,
      revision: 1,
    })
    expect(store.confirm(owner, token, 11, authorize)).toEqual(retry)
    expect(state(draft.projectId)?.revision).toBe(1)
  })
})
