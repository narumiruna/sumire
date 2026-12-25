import { mkdir, readFile, symlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import { afterEach, expect, it, vi } from "vitest"
import { McpAdmin } from "../src/admin/mcp.js"
import { createCodingExecutionFactory } from "../src/agent/coding-execution.js"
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

const names = ["read", "write", "edit", "bash"]
const permissions = names.map((name) => `native_${name}`)

async function setup() {
  // Seed a pre-upgrade database with the original four grants.
  const fixture = await createPiFixture()
  cleanup.push(fixture.cleanup)
  const settings = { ...fixture.settings, vmBackend: "native" as const }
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
  expect(store.snapshot().policy.tools.filter((name) => names.includes(name))).toHaveLength(4)
  expect(factory.toolNames).toEqual(expect.arrayContaining(permissions))
  expect(await factory.toolAvailability?.()).toMatchObject({
    native_bash: { available: true, reason: expect.stringContaining("without VM isolation") },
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
  enable(["native_read"])
  const peer = await open(456)
  expect(peer.getActiveToolNames().sort()).toEqual(["codemode", "read"])
  expect(peer.systemPrompt).not.toContain("- bash:")
})

it("uses the chat's separate native cwd for direct and nested calls and rechecks policy", async () => {
  const { fixture, settings, enable, open } = await setup()
  vi.stubEnv("BOT_TOKEN", "must-not-be-inherited")
  enable(permissions)
  const session = await open()
  expect(session.systemPrompt).toContain("without VM isolation")
  expect(session.cwd).toBe(path.join(settings.botSessionLogDir, "123/native-workspace"))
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
  expect(await readFile(path.join(session.cwd, "value.txt"), "utf8")).toBe("afterok")
  expect(await readFile(path.join(guest, "value.txt"), "utf8")).toBe("guest")
  const peer = await open(456)
  const missing = await callDurableTool(peer, "read", { path: "value.txt" })
  expect(missing.isError).toBe(true)
  await session.dispose()
  const reopened = await open()
  const persisted = await callDurableTool(reopened, "bash", { command: "cat value.txt" })
  expect(JSON.stringify(persisted.content)).toContain("afterok")
  enable([])
  const revoked = await callDurableTool(reopened, "write", { path: "value.txt", content: "bad" })
  expect(revoked.isError).toBe(true)
  expect(await readFile(path.join(reopened.cwd, "value.txt"), "utf8")).toBe("afterok")
})

it("runs direct and CodeMode bash offline without host programs or credentials", async () => {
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
  enable(["native_bash"])
  const session = await open()
  expect(session.systemPrompt).toContain("just-bash")
  const env = await callDurableTool(session, "bash", {
    command: 'printf "%s|%s" "$GH_TOKEN" "$OTTER_TOKEN"',
  })
  expect(env.content).toEqual([{ type: "text", text: "|" }])
  const direct = await callDurableTool(session, "bash", { command: "node --version" })
  expect(direct.isError).toBe(true)
  const nested = await fixture.script(
    session,
    `text((await tools.bash({command:'for cmd in node curl git python3 js-exec; do if command -v "$cmd"; then exit 1; fi; done; printf offline'})).output)`,
  )
  expect(nested.isError).toBeFalsy()
  expect(nested.content).toContainEqual({ type: "text", text: "offline" })
})

it("mounts only the native chat workspace and rejects symlinks to other files", async () => {
  const { enable, open } = await setup()
  enable(["native_bash"])
  const session = await open()
  const peer = await open(456)
  const outside = path.join(peer.cwd, "private.txt")
  await writeFile(outside, "peer-only")
  await symlink(outside, path.join(session.cwd, "link.txt"))
  for (const file of [outside, path.relative(session.cwd, outside), "link.txt"]) {
    const result = await callDurableTool(session, "bash", { command: `cat '${file}'` })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).not.toContain("peer-only")
  }
  await callDurableTool(session, "bash", { command: `printf changed > '${outside}'` })
  expect(await readFile(outside, "utf8")).toBe("peer-only")
})

it("does not resume previously admitted QEMU work after switching backend at the same epoch", async () => {
  const { fixture, enable, open } = await setup()
  enable([...permissions, ...names])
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
  const { settings } = await setup()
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
  expect(await readFile(file, "utf8")).toBe("bytes")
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
