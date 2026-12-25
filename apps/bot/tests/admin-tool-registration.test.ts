import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { POLICY_MAX_NAMES } from "@narumitw/sumire-policy"
import { expect, it } from "vitest"
import { AdminStore } from "../src/admin/store.js"

it("enables first-seen tools without changing admission, pauses, or server gates", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sumire-tools-"))
  const file = path.join(directory, "admin.sqlite")
  let store = new AdminStore(file, 42)
  try {
    const policy = store.snapshot().policy
    policy.privateUsers = [42, 43]
    policy.pausedChatIds = [43]
    store.save(policy, 1, "42")
    store.applied(2, true)
    const before = store.snapshot()
    store.registerTools(["read", "mcp__fixture__echo", "read"])
    const state = store.snapshot()
    expect(state).toMatchObject({ revision: 3, applied: 3, status: "applied", epoch: before.epoch })
    expect(state.policy.tools).toEqual(["read", "mcp__fixture__echo"])
    expect(store.allowsTool(43, "read")).toBe(false)
    expect(store.allowsTool(42, "read")).toBe(true)
    expect(store.allowsTool(99, "read")).toBe(false)
    expect(store.allowsTool(42, "mcp__fixture__echo", "fixture")).toBe(false)
    expect(state.policy.servers).toEqual(before.policy.servers)
    expect(state.policy.pausedChatIds).toEqual(before.policy.pausedChatIds)
    store.registerTools(["read", "mcp__fixture__echo"])
    expect(store.snapshot()).toEqual(state)

    state.policy.tools = []
    store.save(state.policy, state.revision, "42")
    store.applied(4, true)
    store.close()
    store = new AdminStore(file, 42)
    store.registerTools(["read", "mcp__fixture__echo", "write"])
    expect(store.snapshot().policy.tools).toEqual(["write"])
    expect(store.listAudit(0).filter((entry) => entry.operation === "tools.register")).toHaveLength(
      2,
    )
  } finally {
    store.close()
    await rm(directory, { recursive: true, force: true })
  }
})

it.each(["pending", "failed"])(
  "does not apply a %s revision or change existing selections",
  async (status) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "sumire-tools-"))
    const store = new AdminStore(path.join(directory, "admin.sqlite"), 42)
    try {
      const policy = store.snapshot().policy
      policy.tools = ["existing"]
      store.save(policy, 1, "42")
      if (status === "failed") store.applied(2, false)
      store.registerTools(["existing", "new_tool"])
      expect(store.snapshot()).toMatchObject({ status, applied: 0 })
      expect(store.snapshot().policy.tools).toEqual(["existing", "new_tool"])
      expect(store.allowsTool(42, "new_tool")).toBe(false)
    } finally {
      store.close()
      await rm(directory, { recursive: true, force: true })
    }
  },
)

it("keeps full policies available and retries overflow after space is freed", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sumire-tools-full-"))
  const store = new AdminStore(path.join(directory, "admin.sqlite"), 42)
  try {
    const policy = store.snapshot().policy
    policy.privateUsers = [42]
    policy.tools = Array.from({ length: 512 }, (_, i) => `known_${i}`)
    const saved = store.save(policy, 1, "42")
    store.applied(saved.revision, true)
    const before = store.snapshot()
    expect(() => store.registerTools(["new_a", "new_b"])).not.toThrow()
    expect(store.snapshot()).toEqual(before)
    expect(store.allows(42)).toBe(true)
    expect(
      store.db.prepare("SELECT name FROM known_tools WHERE name='new_a'").get(),
    ).toBeUndefined()

    // Free one slot. Only the first new name fits. A removed known name stays denied.
    policy.tools = policy.tools.slice(1)
    const freed = store.save(policy, before.revision, "42")
    store.applied(freed.revision, true)
    store.registerTools(["known_0", "new_a", "new_b"])
    const after = store.snapshot()
    expect(after.policy.tools).toHaveLength(512)
    expect(after.policy.tools).toContain("new_a")
    expect(after.policy.tools).not.toContain("known_0")
    expect(after.policy.tools).not.toContain("new_b")
    expect(store.allows(42)).toBe(true)
  } finally {
    store.close()
    await rm(directory, { recursive: true, force: true })
  }
})

it.each([513, 1024])(
  "remembers %s denied discovery names without applying the permission-list count limit",
  async (count) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "sumire-tools-discovery-"))
    const store = new AdminStore(path.join(directory, "admin.sqlite"), 42)
    try {
      const names = Array.from({ length: count }, (_, index) => `mcp__bulk__tool_${index}`)
      const before = store.snapshot()
      expect(() => store.registerTools([...names, ""], false)).toThrow()
      expect(store.db.prepare("SELECT name FROM known_tools").all()).toEqual([])
      store.registerTools(names, false)
      expect(store.db.prepare("SELECT name FROM known_tools").all()).toHaveLength(count)
      expect(store.snapshot()).toEqual(before)
      store.registerTools(names)
      expect(store.snapshot()).toEqual(before)
    } finally {
      store.close()
      await rm(directory, { recursive: true, force: true })
    }
  },
)

it("remembers approval-only tools without changing policy or enabling them later", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sumire-tools-"))
  const store = new AdminStore(path.join(directory, "admin.sqlite"), 42)
  try {
    const before = store.snapshot()
    store.registerTools(["approval_only"], false)
    expect(store.snapshot()).toEqual(before)
    expect(store.db.prepare("SELECT name FROM known_tools").all()).toEqual([
      { name: "approval_only" },
    ])
    store.registerTools(["approval_only"])
    expect(store.snapshot()).toEqual(before)
    expect(() => store.registerTools([""], false)).toThrow()
  } finally {
    store.close()
    await rm(directory, { recursive: true, force: true })
  }
})

it.each(["qemu", "native"] as const)(
  "migrates native grants without promoting either shell when starting on %s",
  async (first) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "sumire-coding-tools-"))
    const file = path.join(directory, "admin.sqlite")
    let store = new AdminStore(file, 42)
    try {
      const policy = store.snapshot().policy
      policy.privateUsers = [42]
      policy.tools = ["codemode", "bash", "write", "native_read", "native_edit", "native_bash"]
      store.registerTools([...policy.tools, "native_write", "read", "edit"], false)
      const saved = store.save(policy, 1, "42")
      store.applied(saved.revision, true)
      const select = (backend: "native" | "qemu") => {
        const names = store.selectCodingBackend(backend)
        store.registerTools(names, backend === "qemu")
        return store.snapshot().policy.tools
      }
      const guest = ["codemode", "bash", "write"]
      const native = ["codemode", "read", "edit", "just_bash"]
      expect(select(first)).toEqual(first === "qemu" ? guest : native)
      expect(select("native")).toEqual(native)
      expect(store.allowsTool(42, "bash")).toBe(false)
      expect(store.allowsTool(42, "just_bash")).toBe(true)
      const migrated = store.snapshot()
      expect(migrated.epoch).toBe(saved.epoch)
      store.close()
      store = new AdminStore(file, 42)
      expect(select("native")).toEqual(native)
      expect(store.snapshot()).toEqual(migrated)
      const edited = store.save(
        { ...policy, tools: ["codemode", "bash", "read"] },
        migrated.revision,
        "42",
      )
      store.applied(edited.revision, true)
      expect(select("qemu")).toEqual(guest)
      expect(store.snapshot().revision).toBeGreaterThan(edited.revision)
      expect(select("native")).toEqual(["codemode", "bash", "read"])
    } finally {
      store.close()
      await rm(directory, { recursive: true, force: true })
    }
  },
)

it.each([false, true])(
  "defers excess grants across backend switches and restarts (manually revoked: %s)",
  async (revoke) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "sumire-coding-full-"))
    const file = path.join(directory, "admin.sqlite")
    let store = new AdminStore(file, 42)
    try {
      const save = (tools: string[]) => {
        const { policy, revision } = store.snapshot()
        const saved = store.save({ ...policy, privateUsers: [42], tools }, revision, "42")
        store.applied(saved.revision, true)
      }
      const select = (backend: "native" | "qemu") => {
        const names = store.selectCodingBackend(backend)
        store.registerTools(names, backend === "qemu")
        return store.snapshot().policy.tools
      }
      const other = Array.from({ length: POLICY_MAX_NAMES - 4 }, (_, i) => `mcp__bulk__tool_${i}`)
      const native = ["read", "edit", "write", "just_bash"]
      select("native")
      save([...native, "bash"])
      select("qemu")
      const guest = [...other, "read", "edit", "write", "bash"]
      save(guest)

      expect(select("native")).toEqual([...other, ...native])
      expect(store.allowsTool(42, "bash")).toBe(false)
      const full = store.snapshot()
      select("native")
      expect(store.snapshot()).toEqual(full)
      expect(select("qemu")).toEqual(guest)
      expect(select("native")).toEqual([...other, ...native])

      const freed = [...other.slice(1), ...native]
      if (revoke) save([...freed, "bash"])
      save(freed)
      store.close()
      store = new AdminStore(file, 42)
      expect(select("native")).toEqual(revoke ? freed : [...freed, "bash"])
      expect(store.allowsTool(42, "bash")).toBe(!revoke)
      const restored = store.snapshot()
      select("native")
      expect(store.snapshot()).toEqual(restored)
    } finally {
      store.close()
      await rm(directory, { recursive: true, force: true })
    }
  },
)

const oldCanvasTools = ["open_three_canvas", "build_three_project", "unpublish_three_scene"]
const canvasTools = ["threejs_open_canvas", "threejs_build_project", "threejs_unpublish_scene"]

it.each([
  { grants: oldCanvasTools, expected: canvasTools },
  { grants: ["build_three_project"], expected: ["threejs_build_project"] },
  { grants: [], expected: [] },
  { grants: ["open_three_canvas"], known: ["threejs_open_canvas"], expected: [] },
  {
    grants: ["unpublish_three_scene", "threejs_unpublish_scene"],
    expected: ["threejs_unpublish_scene"],
  },
])("migrates canvas grants: $grants", async ({ grants, expected, known = [] }) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sumire-canvas-tools-"))
  const file = path.join(directory, "admin.sqlite")
  let store = new AdminStore(file, 42)
  try {
    store.registerTools([...oldCanvasTools, ...known], false)
    const policy = store.snapshot().policy
    policy.privateUsers = [42]
    policy.tools = ["read", ...grants]
    const saved = store.save(policy, 1, "42")
    store.applied(saved.revision, true)
    store.close()

    store = new AdminStore(file, 42)
    const migrated = store.snapshot()
    const revision = saved.revision + (grants.length ? 1 : 0)
    expect(migrated).toMatchObject({ revision, applied: revision, epoch: saved.epoch })
    expect(migrated.policy.tools).toEqual(["read", ...expected])
    store.registerTools(canvasTools)
    expect(store.snapshot()).toEqual(migrated)
    store.close()
    store = new AdminStore(file, 42)
    expect(store.snapshot()).toEqual(migrated)
  } finally {
    store.close()
    await rm(directory, { recursive: true, force: true })
  }
})

const formerLiveTools = [
  "create_three_scene",
  "read_three_scene",
  "update_three_scene",
  "build_three_project",
  "unpublish_three_scene",
]

it.each([undefined, ...formerLiveTools])(
  "replaces the old scene permissions without promoting partial access (missing %s)",
  async (missing) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "sumire-canvas-tools-"))
    const file = path.join(directory, "admin.sqlite")
    let store = new AdminStore(file, 42)
    try {
      const policy = store.snapshot().policy
      policy.privateUsers = [42]
      policy.tools = ["read", ...formerLiveTools.filter((name) => name !== missing)]
      const previous = store.save(policy, 1, "42")
      store.applied(previous.revision, true)
      store.close()
      store = new AdminStore(file, 42)
      const current = store.snapshot()
      expect(current).toMatchObject({
        epoch: previous.epoch,
        revision: 3,
        applied: 3,
        status: "applied",
      })
      const expected = ["read"]
      if (missing !== "build_three_project") expected.push("threejs_build_project")
      if (missing !== "unpublish_three_scene") expected.push("threejs_unpublish_scene")
      if (!missing) expected.push("threejs_open_canvas")
      expect(current.policy.tools).toEqual(expected)
      expect(store.allowsTool(42, "threejs_open_canvas")).toBe(!missing)
      expect(
        store.listAudit(0).filter((entry) => entry.operation === "tools.live-canvas"),
      ).toHaveLength(1)
      store.close()
      store = new AdminStore(file, 42)
      expect(store.snapshot()).toEqual(current)
    } finally {
      store.close()
      await rm(directory, { recursive: true, force: true })
    }
  },
)

it.each(["pending", "failed", "applied"])(
  "does not restore denied live access or apply a %s policy during upgrade",
  async (status) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "sumire-canvas-tools-"))
    const file = path.join(directory, "admin.sqlite")
    let store = new AdminStore(file, 42)
    try {
      const policy = store.snapshot().policy
      policy.privateUsers = [42]
      policy.tools = [...formerLiveTools]
      if (status === "applied") store.registerTools(["open_three_canvas"], false)
      const saved = store.save(policy, 1, "42")
      if (status !== "pending") store.applied(saved.revision, status === "applied")
      store.close()
      store = new AdminStore(file, 42)
      expect(store.snapshot()).toMatchObject({ status, applied: status === "applied" ? 3 : 0 })
      expect(store.allowsTool(42, "threejs_open_canvas")).toBe(false)
      expect(store.snapshot().policy.tools.includes("threejs_open_canvas")).toBe(
        status !== "applied",
      )
    } finally {
      store.close()
      await rm(directory, { recursive: true, force: true })
    }
  },
)

it("rolls back first-seen records if policy validation fails", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sumire-tools-"))
  const store = new AdminStore(path.join(directory, "admin.sqlite"), 42)
  try {
    const before = store.snapshot()
    expect(() => store.registerTools([""])).toThrow()
    expect(store.snapshot()).toEqual(before)
    expect(store.db.prepare("SELECT * FROM known_tools").all()).toEqual([])
  } finally {
    store.close()
    await rm(directory, { recursive: true, force: true })
  }
})
