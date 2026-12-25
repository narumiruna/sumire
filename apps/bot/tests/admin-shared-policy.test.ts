import { mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { initialPolicy } from "@narumitw/sumire-policy"
import { afterEach, expect, it } from "vitest"
import { AdminStore } from "../src/admin/store.js"
import { inherited, legacyPolicy, seedLegacyPolicy } from "./helpers/legacy-policy.js"

const roots: string[] = []
const stores = new Set<AdminStore>()
function open(file: string) {
  const store = new AdminStore(file, 7)
  stores.add(store)
  return store
}
function close(store: AdminStore) {
  store.close()
  stores.delete(store)
}
function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "sumire-shared-policy-"))
  roots.push(root)
  const store = open(path.join(root, "admin.sqlite"))
  store.applied(1, true)
  store.db.exec("PRAGMA user_version=5")
  return store
}
afterEach(() => {
  for (const store of stores) close(store)
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it("pauses approved chats gaining capabilities or changing model, including off-page chats, exactly once", () => {
  const store = fixture()
  const { file } = store
  const shared = {
    ...initialPolicy(),
    tools: ["read"],
    skills: ["review"],
    servers: ["docs"],
    models: ["test/a", "test/b"],
    model: "test/a",
    thinking: "high" as const,
    privateUsers: Array.from({ length: 205 }, (_, i) => i + 1),
    groups: [-10, -11],
  }
  const old = legacyPolicy(shared)
  old.tools = ["read", "bash"]
  old.skills = ["review", "private"]
  old.servers = ["docs", "other"]
  old.models = ["test/a", "test/b", "test/c"]
  const active = { ...inherited, enabled: true }
  old.chats = {
    "1": {
      ...active,
      tools: ["read", "bash"],
      skills: ["private", "review"],
      servers: ["docs", "other"],
    },
    "2": { ...active, skills: [] },
    "3": { ...active, servers: [] },
    "4": { ...active, models: ["test/a"] },
    "5": { ...active, model: "test/b" },
    "6": { ...active, thinking: "low" },
    "7": { ...active, models: ["test/b"] },
    "205": { ...active, tools: [] },
    "-10": { ...active, enabled: false },
    "-11": { ...active, tools: ["read"] },
    "-50": { ...active, tools: ["outside"], skills: ["chat-only"] },
  }
  seedLegacyPolicy(store, old)
  close(store)
  const upgraded = open(file)
  const snapshot = upgraded.snapshot()
  expect(snapshot).toEqual({
    revision: 2,
    epoch: 2,
    applied: 1,
    status: "pending",
    policy: { ...shared, pausedChatIds: [2, 3, 4, 5, 7, 205, -10] },
  })
  expect(upgraded.allows(1)).toBe(false)
  const audit = upgraded.listAudit(0).filter((row) => row.operation === "settings.shared-policy")
  expect(audit).toEqual([
    expect.objectContaining({
      operation: "settings.shared-policy",
      revision: 2,
      target: "paused:6",
      outcome: "migrated",
    }),
  ])
  upgraded.registerTools(["read", "bash", "outside"])
  upgraded.registerSkills(["review", "private", "chat-only"])
  expect(upgraded.snapshot()).toEqual(snapshot)
  upgraded.applied(2, true)
  for (const id of [1, 6, 100, -11]) expect(upgraded.allowsTool(id, "read")).toBe(true)
  for (const id of [2, 3, 4, 5, 7, 205, -10, -50]) expect(upgraded.allows(id)).toBe(false)
  const before = upgraded.snapshot()
  close(upgraded)
  const reopened = open(file)
  expect(reopened.snapshot()).toEqual(before)
  expect(reopened.listAudit(0).filter((row) => row.operation === "settings.shared-policy")).toEqual(
    audit,
  )
  const resumed = reopened.save(
    { ...before.policy, pausedChatIds: before.policy.pausedChatIds.filter((id) => id !== 205) },
    2,
    "7",
  )
  reopened.applied(resumed.revision, true)
  expect(reopened.allowsTool(205, "read")).toBe(true)
  expect(reopened.allowsTool(205, "bash")).toBe(false)
  expect(reopened.allows(-10)).toBe(false)
})

it("defaults missing command settings on read and keeps an empty selection across restarts", () => {
  const store = fixture()
  const { slashCommands, ...legacy } = initialPolicy()
  store.db.exec("PRAGMA user_version=6")
  store.db.prepare("UPDATE settings SET policy=? WHERE id=1").run(JSON.stringify(legacy))
  close(store)
  const upgraded = open(store.file)
  expect(upgraded.snapshot()).toMatchObject({ revision: 1, policy: { slashCommands } })
  const selected = { paused: true, enabled: [] }
  upgraded.save({ ...legacy, slashCommands: selected }, 1, "7")
  upgraded.save({ ...legacy, tools: ["native_bash"] }, 2, "7")
  close(upgraded)
  const reopened = open(store.file)
  expect(reopened.snapshot()).toMatchObject({
    revision: 3,
    policy: { slashCommands: selected, tools: ["native_bash"] },
  })
  expect(reopened.listAudit(0)[0]).toMatchObject({
    revision: 3,
    operation: "settings.update",
    outcome: "saved",
  })
})

it("does not promote a chat-only model when there is no shared selection", () => {
  const store = fixture()
  const old = legacyPolicy()
  old.privateUsers = [1, 2]
  old.models = ["test/a"]
  old.defaults = { ...inherited }
  old.chats["2"] = {
    ...inherited,
    enabled: true,
    models: ["test/a"],
    model: "test/a",
    thinking: "high",
  }
  seedLegacyPolicy(store, old)
  close(store)
  expect(open(store.file).snapshot().policy).toEqual({
    ...initialPolicy(),
    privateUsers: [1, 2],
    pausedChatIds: [2],
  })
})

it("upgrades policies predating skills without losing session, audit or tool history", () => {
  const store = fixture()
  store.observe(42, "private", "Fixture")
  const session = store.createSession("7")
  store.audit("7", "fixture", 1, "retained")
  const old = legacyPolicy()
  old.privateUsers = [42]
  old.tools = ["read"]
  old.defaults.tools = ["read", "unavailable"]
  old.chats["42"] = { ...inherited, enabled: true, tools: [] }
  const raw = JSON.stringify(old, (key, value) =>
    key === "skills" || key === "slashCommands" ? undefined : value,
  )
  store.db.prepare("UPDATE settings SET policy=? WHERE id=1").run(raw)
  store.db.exec("DROP TABLE known_skills")
  close(store)
  const upgraded = open(store.file)
  expect(upgraded.snapshot().policy).toEqual({
    ...initialPolicy(),
    tools: ["read"],
    privateUsers: [42],
    pausedChatIds: [42],
  })
  expect(upgraded.listAudit(0)[1]?.operation).toBe("fixture")
  expect(upgraded.session(session.value)?.csrf).toBe(session.csrf)
  expect(upgraded.listChats(0)).toEqual([{ id: 42, type: "private", name: "Fixture" }])
  upgraded.registerTools(["unavailable"])
  upgraded.registerSkills(["review"])
  expect(upgraded.snapshot()).toMatchObject({
    revision: 3,
    applied: 1,
    status: "pending",
    policy: { skills: ["review"], tools: ["read"] },
  })
})

it("rolls back v6 and first-seen registration if migration cannot be audited", () => {
  const store = fixture()
  const old = legacyPolicy()
  old.tools = ["read"]
  seedLegacyPolicy(store, old)
  store.db.exec(
    "CREATE TRIGGER block_migration BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'audit blocked'); END",
  )
  close(store)
  expect(() => open(store.file)).toThrow("audit blocked")
  const db = new DatabaseSync(store.file)
  try {
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 5 })
    expect(db.prepare("SELECT policy, revision, epoch, status FROM settings").get()).toEqual({
      policy: JSON.stringify(old),
      revision: 1,
      epoch: 1,
      status: "applied",
    })
    expect(db.prepare("SELECT * FROM known_tools").all()).toEqual([])
  } finally {
    db.close()
  }
})
