import { mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, beforeEach, expect, it } from "vitest"
import { SCENE_CREATOR_LIMIT, type SceneOwner, SceneStore } from "../src/scenes/store.js"
import { house } from "./helpers/three-scene.js"

const owner: SceneOwner = { userId: 73, chatId: -95, topicId: 12 }
let directory: string
let file: string
let now: number
let scenes: SceneStore

beforeEach(() => {
  directory = mkdtempSync(path.join(os.tmpdir(), "sumire-three-scenes-"))
  file = path.join(directory, "three-scenes.sqlite")
  now = 1000
  scenes = new SceneStore(file, () => now)
})
afterEach(() => {
  scenes.close()
  rmSync(directory, { recursive: true, force: true })
})

it("keeps the same public ID and latest revision after time advances and storage reopens", () => {
  const created = scenes.create(owner, house, "creation")
  expect(created).toEqual({
    id: expect.stringMatching(/^[a-f0-9]{32}$/),
    spec: house,
    revision: 1,
    status: "published",
  })
  const editedHouse = { ...house, title: "Summer house" }
  scenes.update(owner, created.id, 1, editedHouse, "edit")
  scenes.close()
  now += 20 * 365 * 24 * 60 * 60 * 1000
  scenes = new SceneStore(file, () => now)
  const updated = { ...created, spec: editedHouse, revision: 2 }
  expect(scenes.readPublic(created.id)).toEqual(editedHouse)
  expect(scenes.readOwned(owner, created.id)).toEqual(updated)
  expect(scenes.readCreated(owner, "creation")).toEqual(updated)
  expect(scenes.readCreated(owner, "edit")).toBeUndefined()
  expect(scenes.create(owner, house, "creation")).toEqual(updated)
  expect(scenes.update(owner, created.id, 1, editedHouse, "edit")).toEqual(updated)
  expect(scenes.list({}).items).toHaveLength(1)
})

it("patches original indices atomically and replays the same request without repeating it", () => {
  const { id } = scenes.create(owner, house, "create")
  const patch = {
    title: "Blue roof",
    light: null,
    editObjects: [{ index: 1, set: { color: "#1122ff", spin: { axis: "y", speed: 1 } } }],
    removeObjects: [0],
    addObjects: [house.objects[0]],
  }
  const first = scenes.patch(owner, id, 1, patch, "edit")
  const roof = { ...house.objects[1], color: "#1122ff", spin: { axis: "y", speed: 1 } }
  expect(first).toMatchObject({ id, revision: 2, status: "published" })
  expect(first.spec).toEqual({
    ...house,
    title: "Blue roof",
    light: undefined,
    objects: [roof, house.objects[0]],
  })
  expect(first.spec).not.toHaveProperty("light")
  expect(scenes.list({ q: "blue" }).items[0]?.title).toBe("Blue roof")
  expect(scenes.patch(owner, id, 1, patch, "edit")).toEqual(first)
  expect(() => scenes.patch(owner, id, 1, patch, "stale")).toThrow(
    expect.objectContaining({ code: "conflict" }),
  )
  expect(() => scenes.patch(owner, id, 1, { title: "Other" }, "edit")).toThrow(
    expect.objectContaining({ code: "conflict" }),
  )
  expect(() => scenes.update(owner, id, 1, first.spec, "edit")).toThrow(
    expect.objectContaining({ code: "conflict" }),
  )
  const latest = scenes.patch(
    owner,
    id,
    2,
    { editObjects: [{ index: 0, set: { spin: null } }] },
    "stop",
  )
  expect(latest.spec.objects[0]).not.toHaveProperty("spin")
  scenes.close()
  scenes = new SceneStore(file)
  expect(scenes.patch(owner, id, 1, patch, "edit")).toEqual(latest)
  expect(scenes.readPublic(id)).toEqual(latest.spec)
})

it("checks the entire patched scene without consuming a revision or receipt on failure", () => {
  const mesh = {
    ...house.objects[0],
    shape: "mesh",
    geometry: { positions: Array(2046 * 3).fill(0) },
  }
  const original = scenes.create(owner, { ...house, objects: Array(4).fill(mesh) }, "create")
  const edit = (patch: unknown) => scenes.patch(owner, original.id, 1, patch, "edit")
  for (const patch of [
    { removeObjects: [4] },
    { editObjects: [{ index: 4, set: { color: "#112233" } }] },
    { editObjects: [{ index: 0, set: { shape: "box" } }] },
    { editObjects: [{ index: 0, set: { geometry: null } }] },
    { editObjects: [{ index: 0, set: { material: { map: "https://example.test" } } }] },
    { addObjects: [mesh] },
    { addObjects: Array(2045).fill(house.objects[0]) },
  ]) {
    expect(() => edit(patch)).toThrow(expect.objectContaining({ code: "invalid" }))
  }
  expect(scenes.readOwned(owner, original.id)).toEqual(original)
  const result = edit({ editObjects: [{ index: 0, set: { shape: "box", geometry: null } }] })
  expect(result.revision).toBe(2)
  expect(result.spec.objects[0]).toEqual(house.objects[0])
})

it("starts a live canvas blank and keeps the send claim and receipt across restarts", () => {
  const opened = scenes.openCanvas(owner, "request")
  const { id } = opened
  expect(opened).toMatchObject({ revision: 1, status: "published" })
  expect(opened.spec).toMatchObject({ description: "", objects: [] })
  expect(scenes.readPublic(id)).toEqual(opened.spec)
  expect(scenes.canvasDelivery(owner, id)).toBeUndefined()
  expect(() => scenes.bindCanvas(owner, id, 25)).toThrow()
  const edit = () => scenes.update(owner, id, 1, house, "edit")
  const patch = (revision: number) => scenes.patch(owner, id, revision, { title: "Late" }, "patch")
  expect(() => patch(1)).toThrow(expect.objectContaining({ code: "conflict" }))
  expect(edit).toThrow(expect.objectContaining({ code: "conflict" }))
  const concurrent = new SceneStore(file)
  try {
    expect(scenes.claimCanvas(owner, id)).toBe(true)
    expect(concurrent.claimCanvas(owner, id)).toBe(false)
    expect(concurrent.canvasByMessage(owner, 0)).toBeUndefined()
  } finally {
    concurrent.close()
  }
  scenes.close()
  scenes = new SceneStore(file)
  expect(scenes.openCanvas(owner, "request")).toEqual(opened)
  expect(scenes.canvasDelivery(owner, id)).toBe("sending")
  expect(scenes.claimCanvas(owner, id)).toBe(false)
  expect(edit).toThrow(expect.objectContaining({ code: "conflict" }))
  expect(() => scenes.bindCanvas(owner, id, 0)).toThrow()
  scenes.bindCanvas(owner, id, 25)
  scenes.close()
  scenes = new SceneStore(file)
  scenes.bindCanvas(owner, id, 25)
  expect(() => scenes.bindCanvas(owner, id, 26)).toThrow()
  expect(scenes.claimCanvas(owner, id)).toBe(false)
  expect(scenes.canvasDelivery(owner, id)).toBe(25)
  expect(scenes.canvasByMessage(owner, 25)).toBe(id)
  expect(edit()).toMatchObject({ revision: 2, spec: house })
  expect(() => scenes.update(owner, id, 1, house, "stale")).toThrow()
  expect(() => scenes.update(owner, id, 2, { ...house, script: "x" }, "next")).toThrow()
  expect(scenes.readPublicData(id)).toEqual({ spec: house, liveRevision: 2 })
  scenes.unpublish(owner, id, "withdraw")
  expect(scenes.openCanvas(owner, "request")).toMatchObject({ id, status: "unpublished" })
  expect(scenes.canvasByMessage(owner, 25)).toBe(id)
  expect(edit).toThrow()
  expect(() => scenes.update(owner, id, 2, house, "late")).toThrow()
  expect(() => patch(2)).toThrow(expect.objectContaining({ code: "conflict" }))
  expect(scenes.readPublic(id)).toBeUndefined()
  expect(scenes.publicCanvas(id)).toBeUndefined()
  expect(scenes.list({}).items).toHaveLength(1)
})

it("treats an unedited legacy canvas as blank without rewriting it or patching its sample objects", () => {
  const opened = scenes.openCanvas(owner, "open")
  const { id } = opened
  scenes.claimCanvas(owner, id)
  scenes.bindCanvas(owner, id, 25)
  using db = new DatabaseSync(file)
  const legacy = JSON.stringify({
    ...opened.spec,
    description: "Old sample",
    objects: house.objects,
  })
  db.prepare("UPDATE scenes SET spec=? WHERE id=?").run(legacy, id)

  expect(scenes.openCanvas(owner, "open")).toEqual(opened)
  expect(scenes.readOwned(owner, id)).toEqual(opened)
  expect(scenes.readPublicData(id)).toEqual({ spec: opened.spec, liveRevision: 1 })
  expect(db.prepare("SELECT spec FROM scenes WHERE id=?").get(id)?.spec).toBe(legacy)
  const first = scenes.patch(owner, id, 1, { addObjects: house.objects }, "draw")
  expect(first.spec.objects).toEqual(house.objects)
  expect(scenes.readPublic(id)).toEqual(first.spec)
})

it("scopes canvas delivery and message lookups to the creator, chat and topic", () => {
  const { id } = scenes.openCanvas(owner, "open")
  const others = [
    { ...owner, userId: 74 },
    { ...owner, chatId: -96 },
    { ...owner, topicId: null },
  ]
  for (const other of others) expect(scenes.claimCanvas(other, id)).toBe(false)
  expect(scenes.claimCanvas(owner, id)).toBe(true)
  for (const other of others) expect(() => scenes.bindCanvas(other, id, 10)).toThrow()
  scenes.bindCanvas(owner, id, 10)
  for (const other of others) {
    expect(scenes.canvasByMessage(other, 10)).toBeUndefined()
    expect(scenes.canvasDelivery(other, id)).toBeUndefined()
    expect(scenes.openCanvas(other, "open").id).not.toBe(id)
  }
  const second = scenes.openCanvas(owner, "another")
  expect(scenes.claimCanvas(owner, second.id)).toBe(true)
  expect(() => scenes.bindCanvas(owner, second.id, 10)).toThrow()
  const withdrawn = scenes.openCanvas(owner, "withdrawn")
  scenes.unpublish(owner, withdrawn.id, "hide")
  expect(scenes.claimCanvas(owner, withdrawn.id)).toBe(false)
})

it("migrates legacy scenes without requiring a delivery or turning them into canvases", () => {
  const scene = scenes.create(owner, house, "static")
  scenes.close()
  using db = new DatabaseSync(file)
  db.exec("DROP TABLE live_canvases; PRAGMA user_version = 1")
  scenes = new SceneStore(file)
  expect(scenes.readPublicData(scene.id)).toEqual({ spec: house })
  expect(scenes.claimCanvas(owner, scene.id)).toBe(false)
  expect(() => scenes.openCanvas(owner, "static")).toThrow()
  expect(scenes.update(owner, scene.id, 1, house, "edit").revision).toBe(2)
  expect(scenes.openCanvas(owner, "new").status).toBe("published")
})

it("rejects different user, chat, or topic owners without changing the scene", () => {
  const created = scenes.create(owner, house, "creation")
  for (const other of [
    { ...owner, userId: 74 },
    { ...owner, chatId: -96 },
    { ...owner, topicId: 13 },
    { ...owner, topicId: null },
  ]) {
    expect(scenes.readOwned(other, created.id)).toBeUndefined()
    expect(scenes.readCreated(other, "creation")).toBeUndefined()
    expect(() => scenes.update(other, created.id, 1, house, "edit")).toThrow(
      expect.objectContaining({ code: "not_found" }),
    )
    expect(() => scenes.patch(other, created.id, 1, { title: "Other" }, "edit")).toThrow(
      expect.objectContaining({ code: "not_found" }),
    )
    expect(() => scenes.unpublish(other, created.id, "hide")).toThrow(
      expect.objectContaining({ code: "not_found" }),
    )
    expect(scenes.create(other, house, "creation").id).not.toBe(created.id)
  }
  expect(scenes.readOwned(owner, created.id)).toEqual(created)
})

it("does not mutate or consume a receipt on invalid or stale requests", () => {
  expect(() => scenes.create(owner, { ...house, html: "<script></script>" }, "creation")).toThrow(
    expect.objectContaining({ code: "invalid" }),
  )
  expect(scenes.list({})).toEqual({ items: [], hasScenes: false })
  const created = scenes.create(owner, house, "creation")
  expect(() => scenes.create(owner, { ...house, title: "Another house" }, "creation")).toThrow(
    expect.objectContaining({ code: "conflict" }),
  )
  expect(() => scenes.unpublish(owner, created.id, "creation")).toThrow(
    expect.objectContaining({ code: "conflict" }),
  )
  expect(() =>
    scenes.update(
      owner,
      created.id,
      1,
      { ...house, camera: { ...house.camera, position: [NaN, 1, 2] } },
      "edit",
    ),
  ).toThrow(expect.objectContaining({ code: "invalid" }))
  expect(() => scenes.update(owner, created.id, 7, house, "edit")).toThrow(
    expect.objectContaining({ code: "conflict" }),
  )
  expect(scenes.readOwned(owner, created.id)).toEqual(created)
  expect(
    scenes.update(owner, created.id, 1, { ...house, title: "Edited house" }, "edit").revision,
  ).toBe(2)
})

it("rolls back a scene change if its invocation receipt cannot be saved", () => {
  const { id } = scenes.create(owner, house, "creation")
  const editedHouse = { ...house, title: "Edited house" }
  using fault = new DatabaseSync(file)
  fault.exec(`CREATE TRIGGER fail_edit_receipt BEFORE INSERT ON scene_invocations
    WHEN NEW.operation = 'update' BEGIN SELECT RAISE(ABORT, 'Receipt write failed'); END;`)
  expect(() => scenes.update(owner, id, 1, editedHouse, "edit")).toThrow("Receipt write failed")
  expect(scenes.readOwned(owner, id)).toMatchObject({ spec: house, revision: 1 })
  expect(scenes.readPublic(id)).toEqual(house)
  fault.exec("DROP TRIGGER fail_edit_receipt")
  expect(scenes.update(owner, id, 1, editedHouse, "edit")).toMatchObject({
    spec: editedHouse,
    revision: 2,
  })
})

it("keeps content and visibility revisions independent through unpublish, edit, and restoration", () => {
  const { id } = scenes.create(owner, house, "creation")
  scenes.unpublish(owner, id, "hide")
  expect(scenes.readPublic(id)).toBeUndefined()
  const editedHouse = { ...house, title: "Edited while hidden" }
  expect(scenes.update(owner, id, 1, editedHouse, "edit")).toEqual({
    id,
    spec: editedHouse,
    revision: 2,
    status: "unpublished",
  })
  expect(scenes.readPublic(id)).toBeUndefined()
  expect(() =>
    scenes.setVisibility(id, { status: "published", expectedVisibilityRevision: 1 }),
  ).toThrow(expect.objectContaining({ code: "conflict" }))
  const restored = scenes.setVisibility(id, { status: "published", expectedVisibilityRevision: 2 })
  expect(restored).toMatchObject({
    row: { id, status: "published", visibilityRevision: 3 },
    changed: true,
  })
  expect(scenes.readPublic(id)).toEqual(editedHouse)
  expect(scenes.unpublish(owner, id, "hide")).toMatchObject({
    id,
    spec: editedHouse,
    revision: 2,
    status: "published",
  })
  expect(scenes.readPublic(id)).toEqual(editedHouse)
})

it("counts unpublished scenes across chats for legacy creation but allows live canvases", () => {
  const first = scenes.create(owner, house, "first")
  scenes.unpublish(owner, first.id, "hide")
  for (let i = 1; i < SCENE_CREATOR_LIMIT; i++) {
    scenes.create({ ...owner, chatId: -100 - i }, house, `new-${i}`)
  }
  expect(scenes.create(owner, house, "first")).toMatchObject({
    id: first.id,
    status: "unpublished",
  })
  expect(() => scenes.create(owner, house, "one-more")).toThrow(
    expect.objectContaining({ code: "quota" }),
  )
  expect(scenes.openCanvas(owner, "live")).toMatchObject({ status: "published" })
  expect(scenes.create({ ...owner, userId: 74 }, house, "one-more").id).not.toBe(first.id)
  expect(scenes.update(owner, first.id, 1, house, "edit")).toMatchObject({
    status: "unpublished",
    revision: 2,
  })
})

it("uses indexed keyset order with a stable ID tie-breaker and filters before paging", () => {
  const matched: string[] = []
  for (let i = 0; i < 60; i++) {
    const sceneOwner = { ...owner, userId: owner.userId + i }
    const scene = scenes.create(
      sceneOwner,
      { ...house, title: i < 31 ? "Hôuse" : "Castle" },
      "creation",
    )
    if (i < 28) matched.push(scene.id)
    else if (i < 31) scenes.unpublish(sceneOwner, scene.id, "hide")
  }
  matched.sort().reverse()
  const query = { q: " HÔU ", status: "published" } as const
  const first = scenes.list(query)
  expect(first.items.map((row) => row.id)).toEqual(matched.slice(0, 25))
  expect(first.hasScenes).toBe(true)
  expect(first.next).toBeDefined()
  const second = scenes.list({ ...query, cursor: first.next })
  expect(second.items.map((row) => row.id)).toEqual(matched.slice(25))
  expect(second.next).toBeUndefined()
  expect(scenes.list({ q: matched[0]?.toUpperCase() }).items.map((row) => row.id)).toEqual(
    matched.slice(0, 1),
  )
  expect(scenes.list({ q: "%" })).toEqual({ items: [], hasScenes: true })
  expect(() => scenes.list({ cursor: first.next, q: "Castle" })).toThrow(
    expect.objectContaining({ code: "invalid" }),
  )
  expect(() => scenes.list({ ...query, cursor: "wrong" })).toThrow(
    expect.objectContaining({ code: "invalid" }),
  )
  const latest = matched[25] as string
  now += 1000
  scenes.setVisibility(latest, { status: "unpublished", expectedVisibilityRevision: 1 })
  expect(scenes.list({}).items[0]).toMatchObject({
    id: latest,
    updatedAt: new Date(now).toISOString(),
  })
})

it("persists and edits extended scene data without changing owner, URL, or visibility rules", () => {
  const spec = {
    ...house,
    shadows: true,
    objects: [
      {
        ...house.objects[0],
        shape: "mesh",
        geometry: { positions: [-0.5, -0.5, 0, 0.5, -0.5, 0, 0, 0.5, 0], indices: [0, 1, 2] },
        material: { model: "physical", roughness: 0.5 },
        spin: { axis: "y", speed: 0.3 },
      },
    ],
  }
  const invalid = {
    ...spec,
    objects: spec.objects.map((mesh) => ({
      ...mesh,
      geometry: { ...mesh.geometry, indices: [0, 1, 3] },
    })),
  }
  expect(() => scenes.create(owner, invalid, "extended-create")).toThrow(
    expect.objectContaining({ code: "invalid" }),
  )
  expect(scenes.list({}).items).toEqual([])
  const created = scenes.create(owner, spec, "extended-create")
  expect(scenes.readPublic(created.id)).toEqual(spec)
  expect(() => scenes.update(owner, created.id, 1, invalid, "extended-edit")).toThrow(
    expect.objectContaining({ code: "invalid" }),
  )
  expect(scenes.readOwned(owner, created.id)).toEqual(created)
  const updated = {
    ...spec,
    objects: [
      ...spec.objects,
      { shape: "cone", position: [0, 1, 0], size: [2, 2, 2], color: "#aabbcc" },
    ],
  }
  expect(scenes.update(owner, created.id, 1, updated, "extended-edit").revision).toBe(2)
  expect(() => scenes.update(owner, created.id, 1, spec, "extended-stale")).toThrow(
    expect.objectContaining({ code: "conflict" }),
  )
  for (const other of [
    { ...owner, userId: 74 },
    { ...owner, chatId: -96 },
    { ...owner, topicId: 13 },
  ]) {
    expect(scenes.readOwned(other, created.id)).toBeUndefined()
    expect(() => scenes.update(other, created.id, 2, spec, "extended-edit")).toThrow(
      expect.objectContaining({ code: "not_found" }),
    )
  }
  scenes.close()
  scenes = new SceneStore(file, () => now)
  expect(scenes.readOwned(owner, created.id)).toMatchObject({ revision: 2, spec: updated })
  expect(scenes.readPublic(created.id)).toEqual(updated)
  scenes.unpublish(owner, created.id, "extended-hide")
  expect(scenes.readPublic(created.id)).toBeUndefined()
  expect(scenes.readOwned(owner, created.id)?.spec).toEqual(updated)
  scenes.setVisibility(created.id, { status: "published", expectedVisibilityRevision: 2 })
  expect(scenes.readPublic(created.id)).toEqual(updated)
})
