import { execFileSync } from "node:child_process"
import { link, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@earendil-works/chord/context"
import { type ExecutionEnv, getOrThrow } from "@earendil-works/pi-durable/env"
import { afterEach, expect, it, vi } from "vitest"
import { RestrictedExecutionEnv } from "../src/agent/just-bash.js"
import {
  createMountSpec,
  virtualPath,
  withCanvasMount,
} from "../src/agent/restricted-filesystem.js"

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "native-mounts-"))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const disk = path.join(root, "workspace")
  const skill = path.join(root, "alpha")
  const filePath = path.join(skill, "SKILL.md")
  const skills = [{ name: "alpha", filePath }]
  await mkdir(path.join(skill, "references"), { recursive: true })
  await writeFile(filePath, "approved")
  await writeFile(path.join(skill, "references/notes.txt"), "reference")
  const open = async (dir = disk, authorize = vi.fn()) => {
    const env = new RestrictedExecutionEnv(await createMountSpec(dir, skills), authorize)
    cleanup.push(() => env.cleanup(context))
    return env
  }
  const env = await open()
  const shell = async (command: string) => {
    let output = ""
    const result = getOrThrow(
      await env.exec(
        command,
        {
          onOutput: (text) => {
            output += text
          },
        },
        context,
      ),
    )
    expect(output).not.toContain(root)
    return { output, exitCode: result.exitCode }
  }
  return { root, disk, filePath, skill, skills, open, env, shell }
}

it("validates mount boundaries and rejects unsafe, overlapping and duplicate roots", async () => {
  const { root, disk, skill, skills, filePath, env } = await fixture()
  for (const file of [
    "",
    "/workspace2/x",
    "../x",
    "a/../../x",
    "/workspace/../workspace/x",
    "/skills/alphabeta/SKILL.md",
    "/skills/alpha/../beta",
    "/tmp/x",
    "a\0b",
    "a\\b",
    disk,
  ]) {
    const result = await env.absolutePath(file, context)
    expect(result.ok, file).toBe(false)
    expect(JSON.stringify(result)).not.toContain(root)
  }
  expect(getOrThrow(await env.absolutePath("folder/../海 星/é.txt", context))).toBe(
    "/workspace/海 星/é.txt",
  )
  for (const name of ["", "..", "alpha/other", "../workspace", "foo\\bar", "a\0b"]) {
    await expect(createMountSpec(disk, [{ name, filePath }])).rejects.toThrow("Skill mount")
  }
  await expect(createMountSpec(disk, [...skills, ...skills])).rejects.toThrow("Skill mount")
  await expect(createMountSpec(skill, skills)).rejects.toThrow("Skill mount")
  await expect(createMountSpec(path.join(skill, "references"), skills)).rejects.toThrow(
    "Skill mount",
  )
  const alias = path.join(root, "alias")
  await symlink(skill, alias)
  await expect(createMountSpec(alias, [])).rejects.toThrow("workspace directory")
  await expect(createMountSpec(path.join(alias, "child"), [])).rejects.toThrow(
    "workspace directory",
  )
  await expect(
    createMountSpec(disk, [{ name: "alias", filePath: path.join(alias, "SKILL.md") }]),
  ).rejects.toThrow("Skill mount")
  await expect(readFile(path.join(skill, "child"))).rejects.toMatchObject({ code: "ENOENT" })
})

it("accepts only a private, existing canvas directory and an exact canvas path", async () => {
  const { root, disk, skill, env } = await fixture()
  const id = "a".repeat(32)
  const tree = path.join(root, "canvas")
  const alias = path.join(root, "alias")
  await mkdir(tree)
  await symlink(tree, alias)
  for (const invalid of ["", "a".repeat(31), id.toUpperCase(), `${id}a`, `../${id}`, `${id}/x`])
    await expect(withCanvasMount(env.spec, { id: invalid, root: tree })).rejects.toThrow(
      "canvas mount",
    )
  for (const invalid of [
    "/",
    "relative",
    root,
    disk,
    skill,
    path.join(skill, "references"),
    alias,
    path.join(root, "missing"),
    `${tree}/../canvas`,
  ])
    await expect(withCanvasMount(env.spec, { id, root: invalid })).rejects.toThrow("canvas mount")
  const spec = await withCanvasMount(env.spec, { id, root: tree })
  const mount = `/threejs/${id}`
  expect(virtualPath(spec, `${mount}/src/./main.ts`)).toBe(`${mount}/src/main.ts`)
  for (const file of [
    "/threejs",
    `${mount}2/file`,
    `${mount}/../${id}/file`,
    `${mount}/../../workspace/file`,
    `..${mount}/file`,
    tree,
  ])
    expect(() => virtualPath(spec, file)).toThrow("EACCES")
  expect(() => virtualPath(env.spec, mount)).toThrow("EACCES")
})

it("shares approved Skill files but neither mutations nor shell scratch space", async () => {
  const { filePath, env, shell } = await fixture()
  const file = "/skills/alpha/SKILL.md"
  expect(getOrThrow(await env.readTextFile(file, context))).toBe("approved")
  expect((await env.writeFile(file, "changed", context)).ok).toBe(false)
  expect(
    await shell(
      `pwd; echo "$HOME"; cat ${file} /skills/alpha/references/notes.txt; echo tmp > /tmp/one`,
    ),
  ).toEqual({ exitCode: 0, output: "/workspace\n/workspace\napprovedreference" })
  expect((await shell(`test ! -f /tmp/one && test ! -f /skills/beta/SKILL.md`)).exitCode).toBe(0)
  for (const command of [
    `echo no > ${file}`,
    `rm ${file}`,
    `mv ${file} moved`,
    `mv ${file} /skills/alpha/new`,
    `ln ${file} copy`,
    `mkdir /skills/beta`,
  ]) {
    expect((await shell(command)).exitCode, command).not.toBe(0)
  }
  expect(await env.exists("moved", context)).toEqual({ ok: true, value: false })
  expect(await readFile(filePath, "utf8")).toBe("approved")
})

it("refuses symlinks, hard-linked files and special files even in recursive operations", async () => {
  const { root, disk, skill, env, shell } = await fixture()
  const outside = path.join(root, "outside")
  await writeFile(outside, "outside-marker")
  await mkdir(path.join(disk, "tree"))
  await link(outside, path.join(disk, "tree/hard"))
  await link(outside, path.join(skill, "hard"))
  await symlink(outside, path.join(disk, "soft"))
  await symlink(root, path.join(disk, "parent"))
  execFileSync("mkfifo", [path.join(disk, "pipe")])
  for (const name of ["tree/hard", "soft", "parent/outside", "pipe", "/skills/alpha/hard"]) {
    expect((await env.openBinaryReader(name, undefined, context)).ok).toBe(false)
    expect((await env.writeFile(name, "changed", context)).ok).toBe(false)
  }
  const result = await shell(`for file in tree/hard soft parent/outside pipe /skills/alpha/hard; do
    if cat "$file" || echo changed > "$file"; then exit 1; fi
  done
  ! cp -r tree copy && ! ln -s soft other && ! ln tree/hard other`)
  expect(result.output).not.toContain("outside-marker")
  expect(result.exitCode).toBe(0)
  expect(await readFile(outside, "utf8")).toBe("outside-marker")
  await expect(readFile(path.join(disk, "copy/hard"))).rejects.toMatchObject({ code: "ENOENT" })
  await rename(disk, `${disk}-saved`)
  await symlink(root, disk)
  expect((await env.readTextFile("outside", context)).ok).toBe(false)
  expect(await env.exec("cat outside", undefined, context)).toMatchObject({
    ok: false,
    error: { message: "Restricted just-bash execution failed" },
  })
})

it("keeps reader metadata, scans and byte offsets on one file and closes after cancellation", async () => {
  const { disk, env } = await fixture()
  const file = path.join(disk, "text")
  await writeFile(file, "\uFEFFhi\n世界")
  const reader = getOrThrow(await env.openBinaryReader("text", undefined, context))
  await rename(file, `${file}.old`)
  await writeFile(file, "replacement")
  const cancel = new AbortController()
  cancel.abort()
  const aborted = withAbortSignal(cancel.signal, context)
  try {
    expect(getOrThrow(await reader.info(context))).toMatchObject({
      size: 12,
      path: "/workspace/text",
    })
    expect(getOrThrow(await reader.scanLines({ startLine: 1 }, context))).toMatchObject({
      start: 6,
      selectedBytes: 6,
    })
    expect(new TextDecoder().decode(getOrThrow(await reader.read(6, 10, context)))).toBe("世界")
    expect(await reader.scanLines({ startLine: 0 }, aborted)).toMatchObject({
      ok: false,
      error: { code: "aborted" },
    })
    expect(await reader.read(0, 20_000_001, context)).toMatchObject({
      ok: false,
      error: { code: "invalid" },
    })
  } finally {
    await reader.close(aborted)
  }
  expect((await reader.info(context)).ok).toBe(false)
  const adapter: ExecutionEnv = env
  expect(await adapter.createTempFile(undefined, context)).toMatchObject({
    ok: false,
    error: { code: "not_supported" },
  })
  expect(await adapter.exec(["true"], undefined, context)).toMatchObject({
    ok: false,
    error: { code: "shell_unavailable" },
  })
})

it("bounds workers across chats and releases capacity on cancellation", async () => {
  const { root, open, env } = await fixture()
  const chats = await Promise.all([1, 2, 3, 4].map((id) => open(path.join(root, String(id)))))
  const abort = new AbortController()
  const pending = chats.map((chat) =>
    chat.exec("echo ready > started; sleep 15", undefined, withAbortSignal(abort.signal, context)),
  )
  const authorize = vi.spyOn(env, "authorize")
  try {
    await vi.waitFor(
      async () => {
        for (const chat of chats)
          expect(await readFile(path.join(chat.spec.workspace.root, "started"), "utf8")).toBe(
            "ready\n",
          )
      },
      { timeout: 5000 },
    )
    expect(await env.exec("echo unexpected > late", { timeout: 0.1 }, context)).toMatchObject({
      ok: false,
      error: { code: "timeout" },
    })
    // The queued worker never reached its dispatch authorization.
    expect(authorize).toHaveBeenCalledOnce()
  } finally {
    abort.abort()
    await Promise.all(pending)
  }
  expect(getOrThrow(await env.exec("test ! -e late", undefined, context))).toEqual({ exitCode: 0 })
}, 10_000)

it("counts workspace waits against deadlines and rechecks permissions after the wait", async () => {
  const { root, env, disk, open } = await fixture()
  const authorize = vi.fn()
  const peer = await open(disk, authorize)
  const other = await open(path.join(root, "chat2"))
  expect(peer.id).toBe(env.id)
  expect(other.id).not.toBe(env.id)
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const holding = env.runExclusive("edit", undefined, () => gate)
  const abort = new AbortController()
  const cancelled = peer.saveAttachment("cancelled", Buffer.from("no"), abort.signal)
  abort.abort()
  const queued = peer.saveAttachment("revoked", Buffer.from("no"))
  try {
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" })
    expect(await peer.exec("echo bad > late", { timeout: 0.05 }, context)).toMatchObject({
      ok: false,
      error: { code: "timeout" },
    })
    expect(getOrThrow(await other.exec("echo independent > value", undefined, context))).toEqual({
      exitCode: 0,
    })
    expect(authorize).not.toHaveBeenCalled()
    authorize.mockImplementationOnce(() => {
      throw new Error("revoked")
    })
  } finally {
    release()
    await holding
  }
  await expect(queued).rejects.toThrow("revoked")
  expect(
    getOrThrow(await peer.exec("test ! -e late && test ! -e value", undefined, context)),
  ).toEqual({ exitCode: 0 })
})
