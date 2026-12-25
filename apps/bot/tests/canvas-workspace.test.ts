import { readdir, readFile, realpath, symlink } from "node:fs/promises"
import { join } from "node:path"
import {
  type ThreeProjectWorker,
  ThreeProjectWorkerError,
} from "@narumitw/sumire-three-projects/worker"
import { afterEach, expect, it, vi } from "vitest"
import { McpAdmin } from "../src/admin/mcp.js"
import { codingWorkspace } from "../src/agent/coding-execution.js"
import type { SendCanvas } from "../src/agent/durable/live-canvas.js"
import { createPiSessionFactory } from "../src/agent/pi-session-factory.js"
import { loadSettings } from "../src/config/settings.js"
import { SceneStore } from "../src/scenes/store.js"
import { ThreeProjectStore } from "../src/three-projects/store.js"
import {
  liveCanvasToolNames,
  openCanvasToolName,
  threeProjectToolName,
} from "../src/three-projects/types.js"
import { createPiFixture } from "./helpers/pi-fixture.js"

const cleanup: (() => unknown)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

const owner = { chatId: -100, userId: 11, topicId: 12 }
let message = 100
function reply(replyToBotMessageId: number, userId = 22, topicId = owner.topicId) {
  const actor = { userId, topicId }
  return {
    delivery: { mode: "default" as const, sourceMessageId: ++message, groupSender: actor },
    sceneAdmission: {
      ...actor,
      selection: { kind: "reply" as const, messageId: replyToBotMessageId },
    },
    projectAdmission: { ...actor, liveCanvas: true as const, replyToBotMessageId },
  }
}

async function setup() {
  const { admin } = loadSettings({
    BOT_ADMIN_ID: "7",
    SUMIRE_ORIGIN: "https://sumire.example.test",
  })
  const pi = await createPiFixture({ admin, vmBackend: "native" })
  cleanup.push(pi.cleanup)
  const { control, runtime } = pi.factory
  const mcp = new McpAdmin(control, pi.settings.botWorkdir, runtime)
  cleanup.push(() => mcp.close())
  const scenes = new SceneStore(join(pi.root, "scenes.sqlite"))
  const store = new ThreeProjectStore({
    database: join(pi.root, "projects.sqlite"),
    drafts: join(pi.root, "drafts"),
    publicPath: join(pi.root, "public"),
    baseDomain: "showcase.example",
  })
  cleanup.push(
    () => scenes.close(),
    () => store.close(),
  )
  const worker = {
    build: vi
      .fn<ThreeProjectWorker["build"]>()
      .mockRejectedValue(new ThreeProjectWorkerError("build")),
    preview: vi.fn<ThreeProjectWorker["preview"]>(),
  }
  const sendCanvas = vi.fn<SendCanvas>().mockResolvedValue(99)
  const factory = await createPiSessionFactory(
    pi.settings,
    pi.logger,
    {
      store: control,
      mcp,
      runtime,
      scenes,
      projects: { store, worker },
      sendCanvas,
    },
    undefined,
    pi.modelRuntime,
  )
  const { policy, revision } = control.snapshot()
  policy.tools = [...liveCanvasToolNames, "read", "write", "edit", "just_bash", "codemode"]
  control.save(policy, revision, "7")
  control.applied(revision + 1, true)
  const create = (id: number) => {
    const canvas = scenes.openCanvas(owner, `canvas:${id}`)
    scenes.claimCanvas(owner, canvas.id)
    scenes.bindCanvas(owner, canvas.id, id)
    const root = `/threejs/${canvas.id}`
    return {
      id: canvas.id,
      root,
      file: `${root}/index.html`,
      disk: join(pi.root, ".telegramagent", "threejs", canvas.id),
    }
  }
  const open = async () => {
    const session = await factory.create(owner.chatId)
    cleanup.push(() => session.dispose())
    return session
  }
  return { pi, open, scenes, worker, sendCanvas, store, first: create(41), second: create(42) }
}

const bundle = (html: string) => ({
  files: [{ path: "index.html", bytes: Buffer.from(html) }],
  desktop: Buffer.from("desktop"),
  mobile: Buffer.from("mobile"),
  browserVersion: "fixture",
})

it("uses the delivered root for the first edit and publishes the worker result, not later edits", async () => {
  const { pi, open, sendCanvas, store, worker } = await setup()
  const session = await open()
  sendCanvas.mockImplementationOnce(async (_, _source, _url, id) => {
    const path = `/threejs/${id}`
    pi.enqueue("write", { path: `${path}/index.html`, content: "first" }, false)
    pi.enqueue(threeProjectToolName, { path })
    return 99
  })
  worker.build.mockImplementationOnce(async (dir, path) =>
    bundle(await readFile(join(dir, path, "index.html"), "utf8")),
  )
  pi.enqueue(openCanvasToolName, {}, false)
  const actor = { userId: owner.userId, topicId: owner.topicId }
  await session.prompt("Create a public game", {
    delivery: { mode: "default", sourceMessageId: ++message, groupSender: actor },
    sceneAdmission: { ...actor, selection: { kind: "none" } },
    projectAdmission: { ...actor, liveCanvas: true },
  })
  const id = sendCanvas.mock.calls[0]?.[3]
  if (!id) throw new Error("No canvas sent")
  expect(JSON.stringify(pi.requests[1]?.messages)).toContain("workspacePath")
  const active = store.activeCanvasRelease(owner, id)
  expect(active?.revision).toBe(1)
  const published = join(
    store.publicPath,
    String(active?.projectId),
    "revisions/1/files/index.html",
  )
  expect(await readFile(published, "utf8")).toBe("first")
  pi.enqueue("write", { path: `/threejs/${id}/index.html`, content: "unpublished" })
  await session.prompt("Change without publishing", reply(99))
  expect(await readFile(join(pi.root, ".telegramagent", "threejs", id, "index.html"), "utf8")).toBe(
    "unpublished",
  )
  expect(await readFile(published, "utf8")).toBe("first")
  expect(store.activeCanvasRelease(owner, id)).toEqual(active)
})

it("leaves legacy releases alone until an explicit copy into the empty directory", async () => {
  const { pi, open, first, store, scenes, worker } = await setup()
  const active = store.publishCanvas(
    owner,
    undefined,
    "legacy",
    bundle("public bundle"),
    first.id,
    scenes,
    () => {},
  )
  const session = await open()
  pi.enqueue("write", { path: "old/index.html", content: "source" }, false)
  pi.enqueue("write", { path: "old/game.js", content: "unpublished edit" })
  await session.prompt("Save original files")
  pi.enqueue("just_bash", { command: `ls ${first.root}` })
  await session.prompt("Find the original project", reply(41))
  expect(await readdir(first.disk)).toEqual([])
  expect(JSON.stringify(pi.requests.at(-1)?.messages)).toContain("requester is the collaborator")
  pi.enqueue("just_bash", {
    command: `cp /workspace/old/index.html /workspace/old/game.js ${first.root}/`,
  })
  await session.prompt("I confirm copying the old project", reply(41, owner.userId))
  const original = join(codingWorkspace(pi.settings, owner.chatId), "old")
  for (const name of ["index.html", "game.js"]) {
    expect(await readFile(join(first.disk, name))).toEqual(await readFile(join(original, name)))
  }
  expect(store.targetForCanvas(owner, first.id)).toEqual(active)
  expect(worker.build).not.toHaveBeenCalled()
})

it("resumes the same files after reopen for a different group member, including nested tools and the worker", async () => {
  const { pi, open, first, worker } = await setup()
  const session = await open()
  pi.enqueue("write", { path: first.file, content: "original" })
  await session.prompt("Start the game", reply(41, owner.userId))
  expect(JSON.stringify(pi.requests[0]?.messages)).toContain(first.root)
  const file = join(first.disk, "index.html")
  expect(await readFile(file, "utf8")).toBe("original")
  await session.dispose()

  const resumed = await open()
  pi.enqueue(
    "codemode",
    {
      code: `await tools.edit({path:${JSON.stringify(first.file)}, edits:[{oldText:'original',newText:'shared'}]});return await tools.read({path:${JSON.stringify(first.file)}})`,
    },
    false,
  )
  pi.enqueue(threeProjectToolName, { path: first.root })
  await resumed.prompt("Continue and publish", reply(41))
  expect(await readFile(file, "utf8")).toBe("shared")
  expect(worker.build.mock.calls[0]?.slice(0, 2)).toEqual([await realpath(first.disk), "."])
  expect(JSON.stringify(pi.requests.at(-1)?.messages)).toContain("shared")
  pi.enqueue("just_bash", { command: `cat ${first.file}` })
  await resumed.prompt("Check after the failed build", reply(41, 33))
  expect(JSON.stringify(pi.requests.at(-1)?.messages.at(-1))).toContain("shared")
})

it("does not grant a mount or select a publish target by path, wrong topic, another canvas, or withdrawal", async () => {
  const { pi, open, scenes, first, second, worker } = await setup()
  const session = await open()
  pi.enqueue("write", { path: first.file, content: "expected" })
  await session.prompt("Save", reply(41))
  for (const input of [reply(42), reply(41, 22, 99), reply(12345), undefined]) {
    pi.enqueue("write", { path: first.file, content: "wrong" })
    await session.prompt(`Use ${first.root}`, input)
  }
  pi.enqueue(threeProjectToolName, { path: first.root })
  await session.prompt("Publish wrong canvas", reply(42))
  expect(worker.build).not.toHaveBeenCalled()
  expect(await readFile(join(first.disk, "index.html"), "utf8")).toBe("expected")
  pi.enqueue("write", { path: second.file, content: "another" })
  await session.prompt("Edit the second canvas", reply(42))
  expect(await readFile(join(second.disk, "index.html"), "utf8")).toBe("another")
  scenes.unpublish(owner, first.id, "withdraw")
  pi.enqueue("write", { path: first.file, content: "withdrawn" })
  await session.prompt("Edit withdrawn canvas", reply(41))
  expect(await readFile(join(first.disk, "index.html"), "utf8")).toBe("expected")
})

it("serializes a canvas across requests until settlement, without locking another canvas or waiting for delivery", async () => {
  const { pi, open, worker, first, second } = await setup()
  const editor = await open()
  const next = await editor.createConversation(undefined, "reply")
  const other = await editor.createConversation(undefined, "reply")
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  worker.build.mockImplementationOnce(async () => {
    await blocked
    throw new ThreeProjectWorkerError("build")
  })
  pi.enqueue("write", { path: first.file, content: "one" }, false)
  pi.enqueue(threeProjectToolName, { path: first.root }, false)
  const firstRun = editor.prompt("Edit and build", reply(41))
  await vi.waitFor(() => expect(worker.build).toHaveBeenCalledOnce())
  const wait = vi.spyOn(editor.harness, "submission")
  pi.enqueue("write", { path: first.file, content: "two" }, false)
  const queued = next.prompt("Edit the same canvas", reply(41, 33))
  try {
    await vi.waitFor(() => expect(wait).toHaveBeenCalled())
    pi.enqueue("write", { path: second.file, content: "independent" })
    await other.prompt("Edit another canvas", reply(42))
    expect(await readFile(join(second.disk, "index.html"), "utf8")).toBe("independent")
    expect(await readFile(join(first.disk, "index.html"), "utf8")).toBe("one")
  } finally {
    pi.enqueueAnswer()
    pi.enqueueAnswer()
    release()
    await Promise.all([firstRun, queued])
  }
  expect(await readFile(join(first.disk, "index.html"), "utf8")).toBe("two")
})

it("keeps Native host bash outside the canvas mount while nested just_bash gets the selected files", async () => {
  const { pi, open, first } = await setup()
  const { control } = pi.factory
  const { policy, revision } = control.snapshot()
  policy.tools.push("bash")
  control.save(policy, revision, "7")
  control.applied(revision + 1, true)
  const session = await open()
  pi.enqueue("bash", { command: "pwd" })
  await session.prompt("Check the host working directory", reply(41))
  expect(JSON.stringify(pi.requests.at(-1)?.messages.at(-1))).toContain("native-workspace")
  await expect(readdir(first.disk)).rejects.toMatchObject({ code: "ENOENT" })
  pi.enqueue("codemode", {
    code: `return await tools.just_bash({command:'printf selected > ${first.file}'})`,
  })
  await session.prompt("Write in the mounted canvas", reply(41))
  expect(await readFile(join(first.disk, "index.html"), "utf8")).toBe("selected")
})

it("rejects a redirected canvas root before reading or writing", async () => {
  const { pi, open, first, second } = await setup()
  const session = await open()
  pi.enqueue("write", { path: first.file, content: "kept" })
  await session.prompt("Save", reply(41))
  await symlink(first.disk, second.disk)
  pi.enqueue("write", { path: second.file, content: "redirected" })
  await session.prompt("Edit", reply(42))
  expect(await readFile(join(first.disk, "index.html"), "utf8")).toBe("kept")
})
