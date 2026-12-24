import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { afterEach, assert, expect, it, vi } from "vitest"

const mib = 1024 * 1024

async function configure(value?: string) {
  vi.resetModules()
  vi.stubEnv("THREE_PROJECT_MAX_MIB", value)
  return (await import("../src/types.js")).threeProjectLimits
}

afterEach(() => vi.unstubAllEnvs())

it.each([
  [undefined, 128],
  ["24", 24],
  ["256", 256],
  ["512", 512],
] as const)(
  "applies %s separately to source and output without changing previews",
  async (value, size) => {
    expect(await configure(value)).toMatchObject({
      sourceBytes: size * mib,
      artifactBytes: size * mib,
      previewBytes: 4 * mib,
      files: 384,
    })
  },
)

it.each(["", " 128", "0", "-24", "23", "513", "032", "1e2", "0x80", "128.1", "NaN", "Infinity"])(
  "rejects invalid budget %j at startup",
  async (value) => {
    await expect(configure(value)).rejects.toThrow("THREE_PROJECT_MAX_MIB")
  },
)

it("keeps the longest render argument below Linux's 32 × 4 KiB limit", async () => {
  const limits = await configure()
  const { makeManifest } = await import("../src/artifacts.js")
  const { workerArgs, maxPath } = await import("../src/worker-phase.js")
  const files = Array.from({ length: limits.files }, (_, i) => ({
    path: `${"a".repeat(120)}/${String(i).padStart(maxPath - 125, "b")}.mjs`,
    bytes: Buffer.alloc(0),
  }))
  files[0] = { path: "index.html", bytes: Buffer.from("ok") }
  expect(makeManifest(files).length).toBeGreaterThan(0)
  const [arg] = workerArgs("render", files)
  assert.isDefined(arg)
  expect(Buffer.byteLength(arg)).toBeLessThan(128 * 1024)
  expect(() => makeManifest([...files, { path: "extra.bin", bytes: Buffer.alloc(0) }])).toThrow(
    "file count",
  )
})

it("builds and admits a public asset above 24 MiB and enforces the lower deployment budget", async () => {
  await configure()
  const { makeManifest, readBounded } = await import("../src/artifacts.js")
  const { readResults, workerArgs } = await import("../src/worker-phase.js")
  const cwd = await mkdtemp(join(tmpdir(), "three-build-"))
  try {
    const assets = join(cwd, "input", "public")
    await mkdir(assets, { recursive: true })
    await writeFile(join(cwd, "input", "index.html"), "<title>Test</title>")
    const model = join(assets, "model.bin")
    await writeFile(model, "model")
    await truncate(model, 25 * mib)
    // Only synthetic input; no project code, browser, or inherited credentials.
    const build = (args: string[]) =>
      promisify(execFile)(
        process.execPath,
        [fileURLToPath(new URL("../resources/build.mjs", import.meta.url)), ...args, "--native"],
        { cwd, env: { HOME: cwd, TMPDIR: cwd, NODE_ENV: "production" }, timeout: 10_000 },
      )
    await build(workerArgs("build", []))
    const files = await readResults("build", async (path, limit) =>
      readBounded(join(cwd, path), limit),
    )
    const asset = files.find(({ path }) => path === "model.bin")
    assert.isDefined(asset)
    expect(asset.bytes.length).toBe(25 * mib)
    expect(asset.bytes.toString("ascii", 0, 5)).toBe("model")
    expect(makeManifest(files).length).toBeGreaterThan(0)

    await configure("24")
    const smaller = await import("../src/artifacts.js")
    const worker = await import("../src/worker-phase.js")
    expect(() => smaller.makeManifest(files)).toThrow("too large")
    const legacy = [
      { path: "index.html", bytes: Buffer.from("x") },
      { path: "asset.bin", bytes: asset.bytes.subarray(0, 24 * mib - 1) },
    ]
    expect(smaller.makeManifest(legacy)).toEqual(makeManifest(legacy))
    await expect(build(worker.workerArgs("build", []))).rejects.toMatchObject({ code: 11 })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

it("accepts an exact, fragmented native source snapshot above 24 MiB", async () => {
  const limits = await configure("25")
  const { receiveFiles } = await import("../src/native-channel.js")
  async function* source() {
    const size = limits.sourceBytes - 1
    yield Buffer.from(`\0[0,[["index.html",1],["public/model.bin",${size}]]]\nx`)
    const block = Buffer.alloc(256 * 1024, 42)
    for (let offset = 0; offset < size; offset += block.length)
      yield block.subarray(0, size - offset)
  }
  const [html, model] = await receiveFiles(source(), "build", limits.sourceBytes)
  expect(html?.bytes.toString()).toBe("x")
  expect(model?.bytes.length).toBe(limits.sourceBytes - 1)
  expect(model?.bytes.at(-1)).toBe(42)
  await expect(receiveFiles(source(), "build", limits.sourceBytes - 1)).rejects.toMatchObject({
    code: "limit",
  })
})

it("bounds the aggregate output before reading and rejects truncated build results", async () => {
  const limits = await configure("24")
  const { readResults } = await import("../src/worker-phase.js")
  const read = vi.fn(async (path: string) =>
    path === "files.json"
      ? Buffer.from(
          JSON.stringify([
            ["index.html", 1],
            ["extra.bin", limits.artifactBytes],
          ]),
        )
      : Buffer.from("x"),
  )
  await expect(readResults("build", read)).rejects.toMatchObject({ code: "limit" })
  expect(read).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenLastCalledWith("result/index.html", 1)
  read.mockResolvedValueOnce(Buffer.from('[["index.html",2]]'))
  await expect(readResults("build", read)).rejects.toMatchObject({ code: "build" })
})
