import { mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { POLICY_MAX_NAMES } from "@narumitw/sumire-policy"
import { afterEach, expect, it } from "vitest"
import { AdminStore } from "../src/admin/store.js"

const directories: string[] = []
const stores = new Set<AdminStore>()
function open(file?: string) {
  if (!file) {
    const directory = mkdtempSync(path.join(os.tmpdir(), "sumire-skills-"))
    directories.push(directory)
    file = path.join(directory, "admin.sqlite")
  }
  const store = new AdminStore(file, 42)
  stores.add(store)
  return store
}
function close(store: AdminStore) {
  stores.delete(store)
  store.close()
}
afterEach(() => {
  for (const store of stores) store.close()
  stores.clear()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

it("enables first-seen skills and preserves pauses, admission, and other settings", () => {
  const store = open()
  const policy = store.snapshot().policy
  policy.privateUsers = [42, 43, 44]
  policy.pausedChatIds = [43]
  policy.skills = ["manual"]
  store.save(policy, 1, "42")
  store.applied(2, true)
  const before = store.snapshot()
  store.registerSkills(["review", "release", "review", "manual"])
  const state = store.snapshot()
  expect(state).toMatchObject({ revision: 3, applied: 3, status: "applied", epoch: before.epoch })
  expect(state.policy).toEqual({
    ...before.policy,
    skills: ["manual", "review", "release"],
  })
  expect(store.allows(43)).toBe(false)
  expect(store.allows(44)).toBe(true)
  expect(store.allows(42)).toBe(true)
  expect(store.allows(99)).toBe(false)
  expect(store.listAudit(0)[0]).toMatchObject({
    actor: "system",
    operation: "skills.register",
    revision: 3,
    outcome: "enabled",
    target: "review, release",
  })
  store.registerSkills(["review", "release"])
  store.registerSkills([])
  expect(store.snapshot()).toEqual(state)
})

it("keeps manual removals after restart and only enables newly loaded skills", () => {
  let store = open()
  store.registerSkills(["review", "release"])
  const state = store.snapshot()
  state.policy.skills = ["release"]
  store.save(state.policy, state.revision, "42")
  store.applied(3, true)
  const file = store.file
  close(store)
  store = open(file)
  store.registerSkills(["review", "release", "new"])
  expect(store.snapshot().policy.skills).toEqual(["release", "new"])
  expect(store.snapshot()).toMatchObject({ revision: 4, applied: 4, status: "applied" })
  expect(store.db.prepare("SELECT name FROM known_skills ORDER BY name").all()).toEqual([
    { name: "new" },
    { name: "release" },
    { name: "review" },
  ])
})

it.each(["pending", "failed"])("does not apply a %s revision when registering skills", (status) => {
  const store = open()
  const policy = store.snapshot().policy
  policy.privateUsers = [42]
  policy.skills = ["existing"]
  store.save(policy, 1, "42")
  if (status === "failed") store.applied(2, false)
  const before = store.snapshot()
  store.registerSkills(["existing", "new"])
  expect(store.snapshot()).toMatchObject({
    status,
    revision: 3,
    applied: 0,
    epoch: before.epoch,
  })
  expect(store.snapshot().policy.skills).toEqual(["existing", "new"])
  expect(store.allows(42)).toBe(false)
})

it("defers overflow skills until capacity is free", () => {
  const store = open()
  const policy = store.snapshot().policy
  policy.privateUsers = [42]
  policy.skills = Array.from({ length: POLICY_MAX_NAMES }, (_, i) => `known_${i}`)
  store.save(policy, 1, "42")
  store.applied(2, true)
  const before = store.snapshot()
  store.registerSkills(["new_a", "new_b"])
  expect(store.snapshot()).toEqual(before)
  expect(store.allows(42)).toBe(true)
  expect(store.db.prepare("SELECT name FROM known_skills WHERE name='new_a'").get()).toBeUndefined()
  policy.skills = policy.skills.slice(1)
  store.save(policy, before.revision, "42")
  store.applied(3, true)
  store.registerSkills(["known_0", "new_a", "new_b"])
  expect(store.snapshot().policy.skills).toHaveLength(POLICY_MAX_NAMES)
  expect(store.snapshot().policy.skills).toContain("new_a")
  expect(store.snapshot().policy.skills).not.toContain("known_0")
  expect(store.snapshot().policy.skills).not.toContain("new_b")
  expect(store.allows(42)).toBe(true)
})

it("rolls back skill registration and rejects duplicate skills without changing state", () => {
  const store = open()
  const before = store.snapshot()
  expect(() => store.registerSkills(["review", ""])).toThrow()
  expect(store.snapshot()).toEqual(before)
  expect(store.db.prepare("SELECT * FROM known_skills").all()).toEqual([])
  expect(store.listAudit(0)).toEqual([])
  const policy = store.snapshot().policy
  policy.skills = ["review", "review"]
  expect(() => store.save(policy, 1, "42")).toThrow()
  expect(store.snapshot()).toEqual(before)
  expect(store.listAudit(0)).toEqual([])
})
