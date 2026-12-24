import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { type ProjectArtifact, threeProjectLimits } from "@narumitw/sumire-three-projects/types"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SceneStore } from "../src/scenes/store.js"
import { ThreeProjectStore } from "../src/three-projects/store.js"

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

function deliveredCanvas(messageId = 11) {
  const canvas = scenes.openCanvas(actor, `canvas:${messageId}`)
  expect(scenes.claimCanvas(actor, canvas.id)).toBe(true)
  scenes.bindCanvas(actor, canvas.id, messageId)
  return canvas.id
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

describe("Three.js project storage", () => {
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
    expect(store.activeCanvasRelease({ ...actor, userId: 222 }, canvas)).toBeUndefined()
    writeFileSync(
      join(store.publicPath, first.projectId, "state.json"),
      JSON.stringify({ revision: 3, manifest: null }),
    )
    expect(store.activeCanvasRelease(actor, canvas)).toBeUndefined()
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

  it("discards an interrupted automatic intent before the switch but recovers a committed switch exactly once", () => {
    const canvas = deliveredCanvas()
    const publish = () =>
      store.publishCanvas(owner, undefined, "request", fixture("live"), canvas, scenes, authorize)
    const db = new DatabaseSync(options.database)
    try {
      db.exec(
        "CREATE TRIGGER stop_discard BEFORE DELETE ON operations BEGIN SELECT raise(ABORT, 'process stopped'); END;",
      )
      fault.at = "switch"
      expect(() => publish()).toThrow(/process stopped/u)
      db.exec("DROP TRIGGER stop_discard")
    } finally {
      db.close()
    }
    fault.at = ""
    restart()
    store.recover(authorize)
    expect(store.activeCanvasRelease(actor, canvas)).toBeUndefined()
    expect(store.boundProjectId(owner, 11)).toBeUndefined()
    fault.at = "receipt"
    expect(() => publish()).toThrow(/after switch/u)
    expect(store.activeCanvasRelease(actor, canvas)).toBeUndefined()
    fault.at = ""
    restart()
    store.recover(authorize)
    expect(store.activeCanvasRelease(actor, canvas)).toMatchObject({ revision: 1 })
    expect(publish()).toEqual(store.target(owner, 11))
    expect(store.activeCanvasRelease(actor, canvas)?.revision).toBe(1)
  })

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
