import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { threejsSkillsPath } from "@narumitw/sumire-pi-threejs"
import { afterEach, expect, it, vi } from "vitest"
import { createPolicyApplier } from "../src/admin/application.js"
import { McpAdmin } from "../src/admin/mcp.js"
import { AdminStore } from "../src/admin/store.js"
import type { DurableSession } from "../src/agent/durable/session.js"
import { createPiSessionFactory } from "../src/agent/pi-session-factory.js"
import { ChatSessionRegistry } from "../src/agent/session-registry.js"
import { legacyPolicy } from "./helpers/legacy-policy.js"
import { createPiFixture } from "./helpers/pi-fixture.js"

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.restoreAllMocks()
})

async function setup(enabled = new Set<string>(), vmBackend: "native" | "qemu" = "qemu") {
  const fixture = await createPiFixture({ vmBackend })
  cleanups.push(() => fixture.cleanup())
  for (const name of ["alpha", "beta"]) {
    const directory = path.join(fixture.settings.botSkillsDir, name)
    await mkdir(directory, { recursive: true })
    await writeFile(
      path.join(directory, "SKILL.md"),
      `---\nname: ${name}\ndescription: Use ${name} for fixture tasks.\n---\nPrivate ${name} instructions.\n`,
    )
  }
  const store = fixture.factory.control
  const mcp = new McpAdmin(store, fixture.root)
  cleanups.push(() => mcp.close())
  const register = vi.spyOn(store, "registerSkills")
  const settings = { ...fixture.settings, botEnabledSkills: enabled }
  const factory = await createPiSessionFactory(
    settings,
    fixture.logger,
    { store, mcp },
    undefined,
    fixture.modelRuntime,
  )
  const sessions: DurableSession[] = []
  cleanups.push(async () => {
    for (const session of sessions) await session.dispose()
  })
  const create = async (id: number) => {
    const session = await factory.create(id)
    sessions.push(session)
    return session
  }
  const save = (update: (policy: ReturnType<typeof store.snapshot>["policy"]) => void) => {
    const state = store.snapshot()
    update(state.policy)
    store.save(state.policy, state.revision, "7")
    store.applied(store.snapshot().revision, true)
  }
  return { fixture, store, mcp, settings, factory, register, create, save }
}

it("starts the production factory after retiring persisted status settings and leaves application pending", async () => {
  const fixture = await createPiFixture()
  cleanups.push(() => fixture.cleanup())
  const previous = fixture.factory.control
  const before = previous.snapshot()
  const raw = JSON.stringify({
    ...legacyPolicy(before.policy),
    statusNotifications: { enabled: true, chatIds: [123] },
  })
  previous.db.prepare("UPDATE settings SET policy=? WHERE id=1").run(raw)
  previous.db.exec("PRAGMA user_version=5")
  const directory = path.join(fixture.settings.botSkillsDir, "retired-status-fixture")
  await mkdir(directory, { recursive: true })
  await writeFile(
    path.join(directory, "SKILL.md"),
    "---\nname: retired-status-fixture\ndescription: A startup fixture.\n---\nFixture instructions.\n",
  )
  const store = new AdminStore(previous.file, fixture.settings.botAdminId)
  cleanups.push(async () => store.close())
  const mcp = new McpAdmin(store, fixture.root)
  cleanups.push(() => mcp.close())
  const register = vi.spyOn(store, "registerSkills")
  const factory = await createPiSessionFactory(
    fixture.settings,
    fixture.logger,
    { store, mcp },
    undefined,
    fixture.modelRuntime,
  )
  expect(register).toHaveBeenCalledOnce()
  expect(factory.skills).toContainEqual({
    name: "retired-status-fixture",
    description: "A startup fixture.",
  })
  expect(store.snapshot()).toMatchObject({
    revision: before.revision + 3,
    epoch: before.epoch + 2,
    applied: before.applied,
    status: "pending",
  })
  expect(store.snapshot().policy).not.toHaveProperty("statusNotifications")
  expect(store.db.prepare("SELECT policy FROM retired_status_notifications").get()?.policy).toBe(
    raw,
  )
  await expect(factory.create(123)).rejects.toThrow("Chat policy")
  expect(fixture.requests).toEqual([])
})

it("discovers skill metadata with the configured filter and registers names once", async () => {
  const { factory, register, create } = await setup(new Set(["alpha", "not-installed"]))
  expect(factory.skills).toEqual([{ name: "alpha", description: "Use alpha for fixture tasks." }])
  expect(register).toHaveBeenCalledExactlyOnceWith(["alpha"])
  const first = await create(123)
  const second = await create(42)
  expect(first.systemPrompt).toContain("<name>alpha</name>")
  expect(first.systemPrompt).not.toContain("<name>beta</name>")
  expect(first.systemPrompt).not.toContain("Private alpha instructions.")
  expect(second.systemPrompt).toBe(first.systemPrompt)
  expect(register).toHaveBeenCalledTimes(1)
})

it("ignores the retired CLI skill name while offering the URL tool", async () => {
  const { factory, create, register } = await setup(
    new Set(["load-public-url", "load-url-content"]),
  )
  expect(factory.skills?.map(({ name }) => name)).toEqual(["load-public-url"])
  expect(register).toHaveBeenCalledExactlyOnceWith(["load-public-url"])
  const session = await create(123)
  expect(session.systemPrompt).toContain("/skills/load-public-url/SKILL.md")
  expect(session.systemPrompt).not.toContain("<name>load-url-content</name>")
  expect(session.getActiveToolNames()).toContain("read_url_content")
})

it.each([256, 257])("keeps startup available with a %i-character skill name", async (length) => {
  const fixture = await createPiFixture()
  cleanups.push(() => fixture.cleanup())
  const longName = "a".repeat(length)
  for (const [directoryName, name] of [
    ["valid", "valid"],
    ["long-name", longName],
  ] as const) {
    const directory = path.join(fixture.settings.botSkillsDir, directoryName)
    await mkdir(directory, { recursive: true })
    await writeFile(
      path.join(directory, "SKILL.md"),
      `---\nname: ${name}\ndescription: A fixture skill.\n---\nFixture instructions.\n`,
    )
  }
  const store = fixture.factory.control
  const mcp = new McpAdmin(store, fixture.root)
  cleanups.push(() => mcp.close())
  const warn = vi.spyOn(fixture.logger, "warn")
  const factory = await createPiSessionFactory(
    fixture.settings,
    fixture.logger,
    { store, mcp },
    undefined,
    fixture.modelRuntime,
  )
  expect(factory.skills).toContainEqual({ name: "valid", description: "A fixture skill." })
  expect(store.snapshot().policy.skills).toContain("valid")
  const session = await factory.create(123)
  cleanups.push(() => session.dispose())
  expect(session.systemPrompt).toContain("<name>valid</name>")
  const diagnostic = "Pi skill skipped"
  if (length === 256) {
    expect(factory.skills?.map((skill) => skill.name)).toContain(longName)
    expect(store.snapshot().policy.skills).toContain(longName)
    expect(session.systemPrompt).toContain(`<name>${longName}</name>`)
    expect(warn).not.toHaveBeenCalledWith(diagnostic, expect.anything())
  } else {
    expect(factory.skills?.map((skill) => skill.name)).not.toContain(longName)
    expect(store.snapshot().policy.skills).not.toContain(longName)
    expect(session.systemPrompt).not.toContain(longName)
    expect(warn).toHaveBeenCalledWith(diagnostic, { "event.name": "pi.skill.skipped" })
    expect(JSON.stringify(warn.mock.calls)).not.toContain("long-name/SKILL.md")
    expect(JSON.stringify(warn.mock.calls)).not.toContain(longName)
  }
})

it.each(["native", "qemu"] as const)(
  "offers only the approved Three.js skill metadata on %s without granting publication",
  async (backend) => {
    const name = "create-threejs-project"
    const { fixture, factory, create, save } = await setup(new Set([name]), backend)
    expect(factory.skills?.map((skill) => skill.name)).toEqual([name])
    save((policy) => {
      policy.skills = [name]
      policy.tools = [backend === "native" ? "native_read" : "read"]
    })
    const session = await create(123)
    const file = path.join(backend === "native" ? threejsSkillsPath : "/skills", name, "SKILL.md")
    expect(session.systemPrompt).toContain(file)
    expect(session.systemPrompt).not.toContain("## Choose the target")
    expect(session.getActiveToolNames()).toEqual(["read"])
    if (backend === "native") {
      const read = await fixture.call(session, "read", { path: file })
      expect(JSON.stringify(read.content)).toContain("## Choose the target")
    }
    save((policy) => {
      policy.skills = []
    })
    expect((await create(42)).systemPrompt).not.toContain(file)
  },
)

it("shares skill selections across isolated guests without granting tools", async () => {
  const { fixture, factory, create, save } = await setup()
  expect(factory.skills).toEqual(
    expect.arrayContaining([
      { name: "alpha", description: "Use alpha for fixture tasks." },
      { name: "beta", description: "Use beta for fixture tasks." },
      expect.objectContaining({ name: "load-public-url" }),
    ]),
  )
  expect(
    factory.skills?.every((skill) => Object.keys(skill).sort().join() === "description,name"),
  ).toBe(true)
  const checkPrompt = async (session: DurableSession) => {
    fixture.enqueueAnswer()
    await session.prompt("Report the visible skills.")
    const systemMessages = fixture.requests
      .at(-1)
      ?.messages.filter((message) => message.role === "system")
    expect(JSON.stringify(systemMessages)).toContain(
      JSON.stringify(session.systemPrompt).slice(1, -1),
    )
    expect(JSON.stringify(systemMessages)).not.toContain("<name>not-installed</name>")
  }
  save((policy) => {
    policy.skills = ["alpha"]
  })
  const first = await create(42)
  expect(first.systemPrompt).toContain("<name>alpha</name>")
  expect(first.systemPrompt).not.toContain("<name>beta</name>")
  expect(first.getActiveToolNames()).toContain("read_url_content")
  expect(first.systemPrompt).toContain("- bash:")
  await checkPrompt(first)

  save((policy) => {
    policy.skills = ["beta", "not-installed"]
    policy.tools = ["read"]
  })
  const selected = await create(123)
  const peer = await create(7)
  expect(peer.sessionFile).not.toBe(selected.sessionFile)
  expect(peer.systemPrompt).toBe(selected.systemPrompt)
  for (const session of [selected, peer]) {
    expect(session.systemPrompt).toContain("<name>beta</name>")
    expect(session.systemPrompt).not.toContain("<name>alpha</name>")
    expect(session.getActiveToolNames()).toEqual(["read"])
    expect(session.systemPrompt).toContain("<addendum>")
    expect(session.systemPrompt).not.toContain("- bash:")
    expect(session.systemPrompt).toContain("/skills/beta/SKILL.md")
    expect(session.systemPrompt).not.toContain(fixture.settings.botSkillsDir)
    expect(session.cwd).toBe("/workspace")
    await checkPrompt(session)
  }
  save((policy) => {
    policy.skills = []
  })
  const empty = await create(8)
  expect(empty.systemPrompt).not.toContain("<available_skills>")
  expect(empty.getActiveToolNames()).toEqual(["read"])
  await checkPrompt(empty)
  save((policy) => {
    policy.skills = ["not-installed"]
  })
  const unavailable = await create(456)
  expect(unavailable.systemPrompt).toBe(empty.systemPrompt)
  await checkPrompt(unavailable)
})

it("applies skill settings changes to restored sessions without registering names again", async () => {
  const { fixture, factory, store, settings, mcp, register, save } = await setup()
  save((policy) => {
    policy.skills = ["alpha"]
  })
  const opened: DurableSession[] = []
  const registry = new ChatSessionRegistry(
    async (chatId) => {
      const session = await factory.create(chatId)
      opened.push(session)
      return session
    },
    settings.botSessionLogDir,
    fixture.logger,
    { control: store },
  )
  cleanups.push(() => registry.dispose())
  const apply = createPolicyApplier(store, registry, {
    validate: async () => {},
    install: () => {},
  })
  fixture.enqueueAnswer()
  await registry.submit(123, "First request")
  expect(opened[0]?.systemPrompt).toContain("<name>alpha</name>")
  const state = store.snapshot()
  state.policy.skills = ["beta"]
  store.save(state.policy, state.revision, "7")
  await apply()
  fixture.enqueueAnswer()
  await registry.submit(123, "Second request")
  expect(opened).toHaveLength(2)
  expect(opened[1]?.systemPrompt).toContain("<name>beta</name>")
  expect(opened[1]?.systemPrompt).not.toContain("<name>alpha</name>")
  expect(JSON.stringify(fixture.requests.at(-1)?.messages)).toContain(
    JSON.stringify(opened[1]?.systemPrompt).slice(1, -1),
  )
  expect(opened[1]?.getActiveToolNames()).toEqual(opened[0]?.getActiveToolNames())
  expect(register).toHaveBeenCalledTimes(1)
  const restarted = await createPiSessionFactory(
    settings,
    fixture.logger,
    { store, mcp },
    undefined,
    fixture.modelRuntime,
  )
  expect(store.snapshot().policy.skills).toEqual(["beta"])
  expect(restarted.skills).toEqual(factory.skills)
})
