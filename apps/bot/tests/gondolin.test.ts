import { mkdir, readFile, realpath, writeFile } from "node:fs/promises"
import path from "node:path"
import { Readable } from "node:stream"
import { ReadonlyProvider, RealFSProvider, VM, type VMOptions } from "@earendil-works/gondolin"
import { afterEach, expect, it, vi } from "vitest"
import { McpAdmin } from "../src/admin/mcp.js"
import { createPiSessionFactory } from "../src/agent/pi-session-factory.js"
import { callDurableTool } from "./helpers/durable-session.js"
import { createPiFixture } from "./helpers/pi-fixture.js"

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

/** Only the VM transport is mocked; factory, durable tools and nested CodeMode are real. */
it("keeps direct and CodeMode tools on QEMU with the same chat-only mount", async () => {
  vi.stubEnv("GONDOLIN_VMM", "krun")
  const fixture = await createPiFixture()
  cleanup.push(() => fixture.cleanup())
  const getModel = fixture.modelRuntime.getModel.bind(fixture.modelRuntime)
  let resize = { maxWidth: 2, maxHeight: 2, maxBytes: 1024 }
  vi.spyOn(fixture.modelRuntime, "getModel").mockImplementation((provider, id) => {
    const model = getModel(provider, id)
    return model && { ...model, inputLimits: { images: { resize } } }
  })
  const vmOptions: VMOptions[] = []
  const execs: string[][] = []
  const closes: ReturnType<typeof vi.fn>[] = []
  vi.spyOn(VM, "create").mockImplementation(async (o = {}) => {
    vmOptions.push(o)
    const mount = o.vfs?.mounts?.["/workspace"]
    if (!(mount instanceof RealFSProvider)) throw new Error("Missing workspace mount")
    const root = mount.rootPath
    const file = async (p: string, writing = false) => {
      if (!p.startsWith("/workspace/")) throw new Error("Unmapped guest path")
      const mapped = path.join(root, p.slice("/workspace/".length))
      const parent = await realpath(writing ? path.dirname(mapped) : mapped)
      if (parent !== root && !parent.startsWith(`${root}/`)) throw new Error("outside workspace")
      return mapped
    }
    const close = vi.fn(async () => {})
    closes.push(close)
    return {
      start: vi.fn(async () => {}),
      close,
      fs: {
        access: async (p: string) => {
          await file(p)
        },
        readFileStream: async (p: string) => Readable.from([await readFile(await file(p))]),
        mkdir: async (p: string) => {
          if (!p.startsWith("/workspace")) throw new Error("Unmapped")
          await mkdir(path.join(root, p.slice("/workspace".length)), { recursive: true })
        },
        writeFile: async (p: string, content: string) => writeFile(await file(p, true), content),
        deleteFile: async () => {},
      },
      exec: (command: string[]) => {
        execs.push(command)
        const result = Promise.resolve({ exitCode: 0 })
        return Object.assign(result, {
          async *output() {
            const text = "guest-only".padStart(60_000, "x")
            yield { text, data: Buffer.from(text), stream: "stdout" }
          },
        })
      },
    } as unknown as VM
  })
  const factory = await createPiSessionFactory(
    fixture.settings,
    fixture.logger,
    {
      store: fixture.factory.control,
      runtime: fixture.factory.runtime,
      mcp: new McpAdmin(
        fixture.factory.control,
        fixture.settings.botWorkdir,
        fixture.factory.runtime,
      ),
    },
    undefined,
    fixture.modelRuntime,
  )
  const session = await factory.create(123)
  cleanup.push(() => session.dispose())
  expect(session.cwd).toBe("/workspace")
  expect(session.systemPrompt).toContain("disposable Gondolin")
  await callDurableTool(session, "write", { path: "answer.txt", content: "before\nsecond\nthird" })
  await callDurableTool(session, "edit", {
    path: "answer.txt",
    edits: [{ oldText: "before", newText: "after" }],
  })
  const read = await callDurableTool(session, "read", { path: "answer.txt", offset: 2, limit: 1 })
  expect(read.isError).toBeFalsy()
  expect(JSON.stringify(read.content)).toContain("second")
  await callDurableTool(session, "write", {
    path: "large.txt",
    content: Array.from({ length: 2_100 }, (_, i) => `line-${i}`).join("\n"),
  })
  const bounded = await callDurableTool(session, "read", { path: "large.txt" })
  expect(bounded.isError).toBeFalsy()
  const boundedText = bounded.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
  expect(boundedText).toContain("line-1999")
  expect(boundedText).not.toContain("line-2000")
  await callDurableTool(session, "write", { path: "long-line.txt", content: "x".repeat(100_000) })
  const oversized = await callDurableTool(session, "read", { path: "long-line.txt" })
  expect(oversized.isError).toBe(true)
  expect(JSON.stringify(oversized.content)).toContain("exceeds 50KB")
  const workspace = vmOptions[0]?.vfs?.mounts?.["/workspace"]
  if (!(workspace instanceof RealFSProvider)) throw new Error("Missing workspace mount")
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAADElEQVR4nGNgoD0AAABkAAGGZDw1AAAAAElFTkSuQmCC",
    "base64",
  )
  await writeFile(path.join(workspace.rootPath, "image.png"), png)
  const nested = await callDurableTool(session, "codemode", {
    code: `text(await tools.read({path:"answer.txt"}));
      image(await tools.read({path:"image.png"}));
      text(await api("bash"));
      const result = await tools.bash({command:"uname -a"});
      text([result.output.length, result.truncated, result.output.slice(-10), result.fullOutputPath].join(":"));`,
  })
  expect(nested.isError).toBeFalsy()
  const content = JSON.stringify(nested.content)
  expect(content).toContain("after")
  expect(content).toContain("last 2,000 lines or 50 KiB")
  expect(content).toContain("51200:true:guest-only:/workspace/.sumire-output/")
  expect(execs.at(-1)?.slice(-2, -1)).toEqual(["uname -a"])
  const image = nested.content.find((block) => block.type === "image")
  if (!image) throw new Error("CodeMode did not return the image")
  expect(image.mimeType).toBe("image/png")
  const resized = Buffer.from(image.data, "base64")
  expect(resized.readUInt32BE(16)).toBeLessThanOrEqual(2)
  expect(resized.readUInt32BE(20)).toBeLessThanOrEqual(2)
  expect(image.data.length).toBeLessThanOrEqual(1024)

  resize = { ...resize, maxBytes: 1 }
  const rejected = await callDurableTool(session, "read", { path: "image.png" })
  expect(rejected.isError).toBe(true)
  expect(rejected.content.some((block) => block.type === "image")).toBe(false)
  expect(closes.every((close) => close.mock.calls.length === 1)).toBe(true)
  const onlineVms = vmOptions.filter(({ sandbox }) => sandbox?.netEnabled)
  expect(onlineVms).toHaveLength(1)
  const [bashVm] = onlineVms
  const isIpAllowed = bashVm?.httpHooks?.isIpAllowed
  for (const [hostname, allowed] of [
    ["api.github.com", true],
    ["example.com", false],
  ] as const) {
    expect(
      await isIpAllowed?.({
        hostname,
        ip: "93.184.216.34",
        family: 4,
        port: 443,
        protocol: "https",
      }),
    ).toBe(allowed)
  }
  for (const o of vmOptions) {
    expect(o.sandbox).toMatchObject({ vmm: "qemu", netEnabled: o === bashVm })
    expect(o.sandbox?.imagePath).toBe("/opt/gondolin/guest")
    for (const [target, mount] of Object.entries(o.vfs?.mounts ?? {})) {
      if (target !== "/workspace") {
        expect(target).toMatch(/^\/skills\//u)
        expect(mount).toBeInstanceOf(ReadonlyProvider)
      }
    }
  }
  const inaccessible = await callDurableTool(session, "read", {
    path: fixture.settings.botSystemPromptPath,
  })
  expect(inaccessible.isError).toBe(true)
  const peer = await factory.create(456)
  cleanup.push(() => peer.dispose())
  const missing = await callDurableTool(peer, "read", { path: "answer.txt" })
  expect(missing.isError).toBe(true)
})
