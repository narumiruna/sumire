import { mkdir, readFile, stat, symlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import { afterEach, expect, it, vi } from "vitest"
import { McpAdmin } from "../src/admin/mcp.js"
import { codingWorkspace, createCodingExecutionFactory } from "../src/agent/coding-execution.js"
import { OutboxDoc } from "../src/agent/durable/state.js"
import { createPiSessionFactory } from "../src/agent/pi-session-factory.js"
import { callDurableTool } from "./helpers/durable-session.js"
import { createPiFixture } from "./helpers/pi-fixture.js"

vi.mock("@narumitw/sumire-pi-gondolin", () => {
  throw new Error("Native execution must not load the VM adapter")
})
vi.mock("@earendil-works/gondolin", () => {
  throw new Error("Native execution must not load the VM SDK")
})

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const close of cleanup.splice(0).reverse()) await close()
})

const permissions = ["read", "write", "edit", "just_bash"]
const names = [...permissions, "bash"]

async function setup() {
  // Seed a database with QEMU grants.
  const fixture = await createPiFixture()
  cleanup.push(fixture.cleanup)
  const settings = { ...fixture.settings, vmBackend: "native" as const }
  const skillDir = path.join(settings.botSkillsDir, "fixture")
  await mkdir(skillDir, { recursive: true })
  await writeFile(
    path.join(skillDir, "SKILL.md"),
    "---\nname: fixture\ndescription: Test skill.\n---\nRead the notes.",
  )
  await writeFile(path.join(skillDir, "notes.txt"), "skill-only")
  const { control: store, runtime } = fixture.factory
  const mcp = new McpAdmin(store, settings.botWorkdir, runtime)
  cleanup.push(() => mcp.close())
  const factory = await createPiSessionFactory(
    settings,
    fixture.logger,
    { store, mcp, runtime },
    undefined,
    fixture.modelRuntime,
  )
  const enable = (grants: string[]) => {
    const { policy, revision } = store.snapshot()
    policy.tools = [...grants, "codemode"]
    store.save(policy, revision, "7")
    store.applied(revision + 1, true)
  }
  const open = async (id = 123) => {
    const session = await factory.create(id)
    cleanup.push(() => session.dispose())
    return session
  }
  return { fixture, factory, settings, store, enable, open }
}

it("requires explicit native grants even for existing QEMU and CodeMode users", async () => {
  const { factory, open, store, enable } = await setup()
  expect(store.snapshot().policy.tools.filter((name) => names.includes(name))).toHaveLength(0)
  expect(factory.toolNames).toEqual(expect.arrayContaining(names))
  expect(await factory.toolAvailability?.()).toMatchObject({
    bash: { available: true, reason: expect.stringContaining("unsandboxed") },
    just_bash: { available: true, reason: expect.stringContaining("without VM isolation") },
    threejs_build_project: { available: false },
    threejs_read_project: { available: false },
  })
  const session = await open()
  expect(session.getActiveToolNames()).toContain("codemode")
  expect(session.getActiveToolNames()).not.toContain("threejs_build_project")
  expect(session.getActiveToolNames()).not.toContain("threejs_read_project")
  for (const name of names) expect(session.getActiveToolNames()).not.toContain(name)
  const denied = await callDurableTool(session, "codemode", {
    code: 'await tools.bash({command:"true"})',
  })
  expect(denied.isError).toBe(true)
  enable(["read"])
  const peer = await open(456)
  expect(peer.getActiveToolNames().sort()).toEqual(["codemode", "read"])
  expect(peer.systemPrompt).not.toContain("- bash:")
})

it("keeps Pi host bash independent of the Telegram command and just_bash", async () => {
  const { fixture, settings, store, enable, open } = await setup()
  enable(["bash"])
  const { policy, revision } = store.snapshot()
  policy.slashCommands.enabled = policy.slashCommands.enabled.filter((id) => id !== "bash")
  store.save(policy, revision, "7")
  store.applied(revision + 1, true)
  vi.stubEnv("BOT_TOKEN", "excluded")
  const session = await open()
  expect(session.getActiveToolNames().sort()).toEqual(["bash", "codemode"])
  const result = await fixture.call(session, "bash", {
    command: 'test -z "$BOT_TOKEN" && node -p "process.version" > host.txt',
  })
  expect(result.isError).toBeFalsy()
  expect(await readFile(path.join(codingWorkspace(settings, 123), "host.txt"), "utf8")).toBe(
    `${process.version}\n`,
  )
  const nested = await fixture.script(
    session,
    'text((await tools.bash({command:"cat host.txt"})).output)',
  )
  expect(nested.content).toContainEqual({ type: "text", text: `${process.version}\n` })
})

it("uses the chat's separate native cwd for direct and nested calls and rechecks policy", async () => {
  const { fixture, settings, enable, open } = await setup()
  vi.stubEnv("BOT_TOKEN", "must-not-be-inherited")
  enable(names)
  const session = await open()
  expect(session.systemPrompt).toContain("without VM isolation")
  expect(session.cwd).toBe("/workspace")
  const disk = codingWorkspace(settings, 123)
  const guest = path.join(settings.botSessionLogDir, "123/workspace")
  await mkdir(guest)
  await writeFile(path.join(guest, "value.txt"), "guest")
  const write = await fixture.call(session, "write", { path: "value.txt", content: "before" })
  expect(write.isError).toBeFalsy()
  const nested = await fixture.script(
    session,
    `
    await tools.edit({path:"value.txt", edits:[{oldText:"before", newText:"after"}]});
    text(await tools.read({path:"value.txt"}));
    text(await tools.bash({command:'test -z "$BOT_TOKEN" && printf ok >> value.txt'}));`,
  )
  expect(nested.isError).toBeFalsy()
  expect(JSON.stringify(nested.content)).toContain("after")
  expect(await readFile(path.join(disk, "value.txt"), "utf8")).toBe("afterok")
  expect(await readFile(path.join(guest, "value.txt"), "utf8")).toBe("guest")
  const peer = await open(456)
  const missing = await callDurableTool(peer, "read", { path: "value.txt" })
  expect(missing.isError).toBe(true)
  await session.dispose()
  const reopened = await open()
  const persisted = await callDurableTool(reopened, "just_bash", { command: "cat value.txt" })
  expect(JSON.stringify(persisted.content)).toContain("afterok")
  enable([])
  for (const [tool, args] of [
    ["read", { path: "value.txt" }],
    ["write", { path: "value.txt", content: "bad" }],
    ["edit", { path: "value.txt", edits: [{ oldText: "afterok", newText: "bad" }] }],
    ["bash", { command: "echo bad > value.txt" }],
    ["just_bash", { command: "echo bad > value.txt" }],
  ] as const) {
    expect((await callDurableTool(reopened, tool, args)).isError).toBe(true)
    expect(
      (
        await callDurableTool(reopened, "codemode", {
          code: `await tools.${tool}(${JSON.stringify(args)})`,
        })
      ).isError,
    ).toBe(true)
  }
  expect(await readFile(path.join(disk, "value.txt"), "utf8")).toBe("afterok")
})

it("runs direct and CodeMode just_bash offline without host programs or credentials", async () => {
  const { fixture, store, enable, open } = await setup()
  vi.stubEnv("OTTER_TOKEN", "synthetic-otter-token")
  const { runtime } = fixture.factory
  if (!runtime) throw new Error("Missing runtime fixture")
  runtime.save(
    "GH_TOKEN",
    { revision: store.snapshot().revision, kind: "secret", value: "synthetic-github-token" },
    "7",
  )
  store.applied(store.snapshot().revision, true)
  enable(["just_bash"])
  const session = await open()
  expect(session.systemPrompt).toContain("just-bash")
  expect(session.getActiveToolNames().sort()).toEqual(["codemode", "just_bash"])
  expect((await callDurableTool(session, "bash", { command: "true" })).isError).toBe(true)
  expect((await fixture.script(session, 'await tools.bash({command:"true"})')).isError).toBe(true)
  const env = await callDurableTool(session, "just_bash", {
    command: 'printf "%s|%s" "$GH_TOKEN" "$OTTER_TOKEN"',
  })
  expect(env.content).toEqual([{ type: "text", text: "|" }])
  const direct = await callDurableTool(session, "just_bash", { command: "node --version" })
  expect(direct.isError).toBe(true)
  const nested = await fixture.script(
    session,
    `text((await tools.just_bash({command:'for cmd in node curl git python3 js-exec; do if command -v "$cmd"; then exit 1; fi; done; printf offline'})).output)`,
  )
  expect(nested.isError).toBeFalsy()
  expect(nested.content).toContainEqual({ type: "text", text: "offline" })
})

it.each(["direct", "codemode"])("rejects another chat's files through %s tools", async (route) => {
  const { settings, enable, open } = await setup()
  enable(permissions)
  const session = await open()
  await open(456)
  const peer = path.join(codingWorkspace(settings, 456), "private.txt")
  await writeFile(peer, "peer-only")
  for (const [tool, args] of [
    ["read", { path: peer }],
    ["edit", { path: peer, edits: [{ oldText: "peer-only", newText: "changed" }] }],
    ["write", { path: peer, content: "changed" }],
    ["just_bash", { command: `cat '${peer}' && printf changed > '${peer}'` }],
  ] as const) {
    const result =
      route === "direct"
        ? await callDurableTool(session, tool, args)
        : await callDurableTool(session, "codemode", {
            code: `const result = await tools.${tool}(${JSON.stringify(args)}); text(result.exitCode ?? result)`,
          })
    if (route === "codemode" && tool === "just_bash")
      expect(result.content).toContainEqual({ type: "text", text: "1" })
    else expect(result.isError, tool).toBe(true)
    expect(JSON.stringify(result.content), tool).not.toContain("peer-only")
    expect(await readFile(peer, "utf8"), tool).toBe("peer-only")
  }
})

it.each(["direct", "codemode"])(
  "allows only reads of approved Skill references through %s tools",
  async (route) => {
    const { settings, enable, open } = await setup()
    enable(permissions)
    const session = await open()
    const file = "/skills/fixture/notes.txt"
    for (const [tool, args, allowed] of [
      ["read", { path: file }, true],
      ["just_bash", { command: `cat ${file}` }, true],
      ["write", { path: file, content: "bad" }, false],
      ["edit", { path: file, edits: [{ oldText: "skill-only", newText: "bad" }] }, false],
      ["just_bash", { command: `echo bad > ${file}` }, false],
      ["read", { path: "/skills/unselected/SKILL.md" }, false],
    ] as const) {
      const result =
        route === "direct"
          ? await callDurableTool(session, tool, args)
          : await callDurableTool(session, "codemode", {
              code: `const result = await tools.${tool}(${JSON.stringify(args)}); if (result.exitCode) throw new Error("command failed"); text(result)`,
            })
      expect(result.isError, tool).toBe(!allowed)
      expect(JSON.stringify(result.content)).not.toContain(settings.projectRoot)
      if (allowed) expect(JSON.stringify(result.content)).toContain("skill-only")
      expect(await readFile(path.join(settings.botSkillsDir, "fixture/notes.txt"), "utf8")).toBe(
        "skill-only",
      )
    }
  },
)

it("mounts only the native chat workspace and rejects symlinks to other files", async () => {
  const { settings, enable, open } = await setup()
  enable(["just_bash"])
  const session = await open()
  await open(456)
  const disk = codingWorkspace(settings, 123)
  const outside = path.join(codingWorkspace(settings, 456), "private.txt")
  await writeFile(outside, "peer-only")
  await symlink(outside, path.join(disk, "link.txt"))
  for (const file of [outside, path.relative(disk, outside), "link.txt"]) {
    const result = await callDurableTool(session, "just_bash", { command: `cat '${file}'` })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).not.toContain("peer-only")
  }
  await callDurableTool(session, "just_bash", { command: `printf changed > '${outside}'` })
  expect(await readFile(outside, "utf8")).toBe("peer-only")
})

it("does not resume previously admitted QEMU work after switching backend at the same epoch", async () => {
  const { fixture, enable, open } = await setup()
  enable(names)
  const old = await fixture.createSession()
  const release = fixture.pauseNextRequest()
  fixture.enqueueAnswer("New request only")
  const pending = old
    .prompt("old request", { delivery: { sourceMessageId: 23, mode: "default" } })
    .catch(() => {})
  try {
    await vi.waitFor(() => expect(fixture.requests).toHaveLength(1))
    await old.dispose()
    await pending
    const session = await open()
    expect((await session.harness.snapshot(OutboxDoc, context))?.pending).toEqual([])
    await session.recoverPending(vi.fn())
    expect(fixture.requests).toHaveLength(1)
    release()
    await session.prompt("new request")
  } finally {
    release()
  }
})

it("saves retrieved attachments in the native workspace without overwriting files or following a directory symlink", async () => {
  const { settings, enable, open } = await setup()
  const create = await createCodingExecutionFactory(settings)
  const authorize = vi.fn()
  const execution = await create({
    chatId: 123,
    skills: [],
    authorize,
    authorizeShell: () => () => {},
    shellEnvironment: async () => ({}),
  })
  cleanup.push(execution.close)
  const save = execution.saveAttachment
  if (!save) throw new Error("Missing attachment writer")
  const file = await save("file.bin", Buffer.from("bytes"))
  expect(file).toBe(path.join(execution.cwd, "telegram-attachments/file.bin"))
  expect(authorize).toHaveBeenCalledWith("read_chat_attachment")
  await expect(save("file.bin", Buffer.from("other"))).rejects.toMatchObject({ code: "EEXIST" })
  const disk = path.join(codingWorkspace(settings, 123), "telegram-attachments/file.bin")
  expect(await readFile(disk, "utf8")).toBe("bytes")
  expect((await stat(disk)).mode & 0o777).toBe(0o600)
  await expect(save("../other", Buffer.from("bad"))).rejects.toThrow("filename")
  enable(permissions)
  const session = await open()
  expect((await callDurableTool(session, "read", { path: file })).content).toEqual([
    { type: "text", text: "bytes" },
  ])
  expect((await callDurableTool(session, "just_bash", { command: `cat ${file}` })).content).toEqual(
    [{ type: "text", text: "bytes" }],
  )
  const workspace = path.join(settings.botSessionLogDir, "456/native-workspace")
  await mkdir(workspace, { recursive: true })
  await symlink(settings.projectRoot, path.join(workspace, "telegram-attachments"))
  const peer = await create({
    chatId: 456,
    skills: [],
    authorize,
    authorizeShell: () => () => {},
    shellEnvironment: async () => ({}),
  })
  cleanup.push(peer.close)
  await expect(peer.saveAttachment?.("file.bin", Buffer.from("bytes"))).rejects.toThrow(
    "workspace directory",
  )
})
