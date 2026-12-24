import { PassThrough, Readable } from "node:stream"
import { buffer } from "node:stream/consumers"
import { afterEach, expect, it, vi } from "vitest"
import * as channel from "../src/native-channel.js"
import { threeProjectLimits } from "../src/types.js"
import { ThreeProjectWorker, type WorkerDetails } from "../src/worker.js"

vi.mock("@earendil-works/gondolin", () => {
  throw new Error("A native worker must not load the VM SDK")
})

afterEach(() => vi.restoreAllMocks())

const files = [{ path: "index.html", bytes: Buffer.from("<html>") }]

it("separates fragmented renderer progress from arbitrary binary files", async () => {
  const stream = new PassThrough()
  const output = [
    { path: "image.png", bytes: Buffer.from([0, 10, 255, 1, 0]) },
    { path: "nested/empty.bin", bytes: Buffer.alloc(0) },
  ]
  stream.write("v2\n")
  channel.sendFiles(stream, 0, output)
  const raw = await buffer(stream)
  const fragmented = Readable.from([...raw].map((byte) => Buffer.from([byte])))
  const progress = new PassThrough()
  await expect(channel.receiveFiles(fragmented, "render", 5, progress)).resolves.toEqual(output)
  progress.end()
  expect((await buffer(progress)).toString()).toBe("v2\n")
})

it.each([
  ["no delimiter", "private"],
  ["bad header", "\0not JSON\n"],
  ["excess data", '\0[0,[["a",1]]]\nab'],
  ["truncated data", '\0[0,[["a",2]]]\na'],
  ["negative size", '\0[0,[["a",-1]]]\n'],
  ["parent path", '\0[0,[["../a",0]]]\n'],
  ["absolute path", '\0[0,[["/a",0]]]\n'],
  [
    "too many entries",
    `\0${JSON.stringify([0, Array(threeProjectLimits.files + 1).fill(["a", 0])])}\n`,
  ],
])("rejects %s before staging or returning files", async (_, wire) => {
  await expect(
    channel.receiveFiles(Readable.from([Buffer.from(wire)]), "build", 5),
  ).rejects.toMatchObject({ code: "unavailable" })
})

it("stops an oversized stream before EOF and enforces the payload limit separately", async () => {
  async function* oversized() {
    yield Buffer.alloc(128 * 1024)
    throw new Error("Read past the wire limit")
  }
  await expect(channel.receiveFiles(oversized(), "build", 5)).rejects.toMatchObject({
    code: "limit",
  })
  async function* overBudget() {
    yield Buffer.from('\0[0,[["large.bin",5],["extra.bin",1]]]\n')
    throw new Error("Read payload before checking total")
  }
  await expect(channel.receiveFiles(overBudget(), "build", 5)).rejects.toMatchObject({
    code: "limit",
  })
  const stream = new PassThrough()
  channel.sendFiles(stream, 0, files)
  await expect(channel.receiveFiles(stream, "build", 5)).rejects.toMatchObject({ code: "limit" })
  const progress = new PassThrough()
  await expect(
    channel.receiveFiles(Readable.from([Buffer.alloc(4097, 65)]), "render", 5, progress),
  ).rejects.toMatchObject({ code: "unavailable" })
  expect(progress.read()).toBeNull()
})

it.each([
  [10, "build"],
  [11, "limit"],
  [12, "asset"],
  [13, "network"],
  [14, "timeout"],
  [15, "unavailable"],
] as const)("maps worker exit %s to %s", async (exit, code) => {
  const stream = new PassThrough()
  channel.sendFiles(stream, exit, [])
  await expect(channel.receiveFiles(stream, "build", 5)).rejects.toMatchObject({ code })
})

it("validates native preview images in the bot and does not fall back to QEMU", async () => {
  const run = vi
    .spyOn(channel, "runNative")
    .mockResolvedValueOnce([
      { path: "browser-version", bytes: Buffer.from("1.2.3.4") },
      { path: "desktop.png", bytes: Buffer.alloc(33) },
      { path: "mobile.png", bytes: Buffer.alloc(33) },
    ])
    .mockRejectedValueOnce(new Error("private socket details"))
  const worker = new ThreeProjectWorker({ backend: "native" })
  const signal = new AbortController().signal
  await expect(worker.preview(files, signal)).rejects.toMatchObject({ code: "preview" })
  const events: WorkerDetails[] = []
  await expect(
    worker.preview(files, signal, (_stage, details) => {
      if (details) events.push(details)
    }),
  ).rejects.toMatchObject({ code: "unavailable" })
  expect(run).toHaveBeenCalledTimes(2)
  expect(events.at(-1)).toMatchObject({ reason: "native_interrupted" })
  expect(JSON.stringify(events)).not.toContain("private")
})

it("keeps a private snapshot for caller-supplied preview files", async () => {
  const input = [{ path: "index.html", bytes: Buffer.from("<html>") }]
  const run = vi.spyOn(channel, "runNative").mockRejectedValueOnce(new Error("offline"))
  const worker = new ThreeProjectWorker({ backend: "native" })
  const preview = worker.preview(input, new AbortController().signal)
  input[0]?.bytes.fill(0)
  await expect(preview).rejects.toMatchObject({ code: "unavailable" })
  expect(run.mock.calls[0]?.[1]).toEqual(files)
})

it("keeps a single slot and cancels the native request on shutdown", async () => {
  const run = vi
    .spyOn(channel, "runNative")
    .mockImplementation(
      (_role, _files, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        ),
    )
  const worker = new ThreeProjectWorker({ backend: "native" })
  const signal = new AbortController().signal
  const work = worker.preview(files, signal)
  await expect(worker.preview(files, signal)).rejects.toMatchObject({ busy: true })
  await worker.close()
  await expect(work).rejects.toMatchObject({ code: "unavailable" })
  await expect(worker.preview(files, signal)).rejects.toMatchObject({ code: "unavailable" })
  expect(run).toHaveBeenCalledOnce()
})
