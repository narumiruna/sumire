import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { ReadonlyProvider, RealFSProvider, type VM, type VMOptions } from "@earendil-works/gondolin"
import { afterEach, expect, it, vi } from "vitest"
import { type GondolinOptions, guestPath } from "../src/gondolin.js"
import { GondolinSandbox, gondolinCodingTools, SandboxCapacity } from "../src/index.js"

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function options(overrides: Partial<GondolinOptions> = {}): Promise<GondolinOptions> {
  const root = await mkdtemp(path.join(tmpdir(), "sumire-gondolin-"))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  return {
    workspace: path.join(root, "workspace"),
    skills: [],
    allowedHosts: ["api.github.com"],
    capacity: new SandboxCapacity(),
    shellEnvironment: async () => ({}),
    authorize: () => {},
    authorizeShell: () => () => {},
    ...overrides,
  }
}

function fakeVm() {
  return { start: vi.fn(async () => {}), close: vi.fn(async () => {}) } as unknown as VM
}

it("uses the supplied adapter for the write and edit definitions", async () => {
  const sandbox = new GondolinSandbox(await options())
  const tools = await gondolinCodingTools(sandbox, ({ name, description, parameters }) => ({
    name: `adapted-${name}`,
    description,
    parameters,
    execute: vi.fn(),
  }))
  expect(tools.map((tool) => tool.name)).toEqual(["read", "bash", "adapted-write", "adapted-edit"])
})

it("closes every invocation on success and failure, with no host fallback", async () => {
  const vms = [fakeVm(), fakeVm()]
  const create = vi.fn(async () => vms[create.mock.calls.length - 1] as VM)
  const sandbox = new GondolinSandbox(await options(), create)
  await expect(sandbox.run("read", undefined, 5, async () => "done")).resolves.toBe("done")
  await expect(
    sandbox.run("write", undefined, 5, async () => {
      throw new Error("failed")
    }),
  ).rejects.toThrow("failed")
  for (const vm of vms) {
    expect(vm.start).toHaveBeenCalledOnce()
    expect(vm.close).toHaveBeenCalledOnce()
  }
  const unavailableCreate = vi.fn(async () => {
    throw new Error("no VMM")
  })
  const unavailable = new GondolinSandbox(await options(), unavailableCreate)
  const action = vi.fn()
  await expect(unavailable.run("bash", undefined, 5, action)).rejects.toThrow("no VMM")
  expect(action).not.toHaveBeenCalled()
  expect(unavailableCreate).toHaveBeenCalledOnce()
})

it("puts placeholders, not ambient credentials or host paths, into VM options", async () => {
  const vm = fakeVm()
  let captured: VMOptions | undefined
  const sandbox = new GondolinSandbox(
    await options({
      shellEnvironment: async () => ({
        GH_TOKEN: "fixture-gh-secret",
        OTTER_TOKEN: "fixture-otter-secret",
        BOT_TOKEN: "must-not-enter",
        PATH: "/host/bin",
        HOME: "/host/home",
      }),
    }),
    async (o) => {
      captured = o
      return vm
    },
  )
  await sandbox.run("bash", undefined, 5, async () => {})
  expect(captured).toMatchObject({
    memory: "512M",
    cpus: 1,
    allowWebSockets: false,
    rootfs: { mode: "cow" },
    dns: { mode: "synthetic" },
    sandbox: { vmm: "qemu" },
  })
  expect(captured?.env).toMatchObject({ HOME: "/root", GH_PROMPT_DISABLED: "1" })
  const env = captured?.env as Record<string, string>
  expect(env.GH_TOKEN).toBeTruthy()
  expect(env.GH_TOKEN).not.toBe("fixture-gh-secret")
  expect(env.OTTER_TOKEN).not.toBe("fixture-otter-secret")
  expect(env).not.toHaveProperty("BOT_TOKEN")
  expect(env.PATH).toBe("/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin")
  expect(Object.keys(captured?.vfs?.mounts ?? {})).toEqual(["/workspace"])
  expect(
    await captured?.httpHooks?.isRequestAllowed?.(new Request("https://api.github.com/user")),
  ).toBe(true)
  expect(
    await captured?.httpHooks?.isRequestAllowed?.(new Request("http://api.github.com/user")),
  ).toBe(false)
  expect(
    await captured?.httpHooks?.isIpAllowed?.({
      hostname: "example.com",
      ip: "93.184.216.34",
      family: 4,
      port: 443,
      protocol: "https",
    }),
  ).toBe(false)
  const isIpAllowed = captured?.httpHooks?.isIpAllowed
  for (const ip of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "::1"]) {
    expect(
      await isIpAllowed?.({
        hostname: "api.github.com",
        ip,
        family: ip.includes(":") ? 6 : 4,
        port: 443,
        protocol: "https",
      }),
    ).toBe(false)
  }
})

it("rechecks authorization after image resolution, before any guest command", async () => {
  let allowed = true
  const vm = fakeVm()
  const sandbox = new GondolinSandbox(
    await options({
      authorize: () => {
        if (!allowed) throw new Error("revoked")
      },
    }),
    async () => {
      allowed = false
      return vm
    },
  )
  const action = vi.fn()
  await expect(sandbox.run("read", undefined, 5, action)).rejects.toThrow("revoked")
  expect(action).not.toHaveBeenCalled()
  expect(vm.start).not.toHaveBeenCalled()
  expect(vm.close).toHaveBeenCalledOnce()
})

it("drains and closes a late VM on cancellation during creation", async () => {
  const vm = fakeVm()
  let finish = (_vm: VM) => {}
  let entered = () => {}
  const enteredPromise = new Promise<void>((resolve) => {
    entered = resolve
  })
  const sandbox = new GondolinSandbox(await options(), () => {
    entered()
    return new Promise<VM>((resolve) => {
      finish = resolve
    })
  })
  const controller = new AbortController()
  const action = vi.fn()
  const result = sandbox.run("bash", controller.signal, 5, action)
  const rejection = expect(result).rejects.toThrow("cancel fixture")
  await enteredPromise
  controller.abort(new Error("cancel fixture"))
  finish(vm)
  await rejection
  expect(action).not.toHaveBeenCalled()
  expect(vm.close).toHaveBeenCalledOnce()
})

it("aborts running work on shutdown and refuses new calls", async () => {
  const vm = fakeVm()
  const sandbox = new GondolinSandbox(await options(), async () => vm)
  let entered = () => {}
  const started = new Promise<void>((resolve) => {
    entered = resolve
  })
  const result = sandbox.run("bash", undefined, 5, async (_vm, signal) => {
    entered()
    await delay(60_000, undefined, { signal })
  })
  const rejection = expect(result).rejects.toThrow()
  await started
  await sandbox.close()
  await rejection
  expect(vm.close).toHaveBeenCalledOnce()
  await expect(sandbox.run("read", undefined, 5, async () => {})).rejects.toThrow("closed")
})

it("bounds running VMs and removes cancelled capacity waiters", async () => {
  const pool = new SandboxCapacity(1)
  const release = await pool.acquire(new AbortController().signal)
  const controller = new AbortController()
  const waiting = pool.acquire(controller.signal)
  const rejected = expect(waiting).rejects.toThrow("withdraw")
  controller.abort(new Error("withdraw"))
  await rejected
  release()
  const next = await pool.acquire(new AbortController().signal)
  next()
  next()
})

it("passes a free slot to the next waiter if the first is cancelled after wakeup", async () => {
  const pool = new SandboxCapacity(1)
  const release = await pool.acquire(new AbortController().signal)
  const first = new AbortController()
  const waiting = pool.acquire(first.signal)
  const rejected = expect(waiting).rejects.toThrow("withdraw after wakeup")
  const next = pool.acquire(AbortSignal.timeout(1_000))

  release()
  first.abort(new Error("withdraw after wakeup"))

  await rejected
  const releaseNext = await next
  releaseNext()
})

it("rejects symlink workspace roots and maps traversal only in the guest namespace", async () => {
  const settings = await options()
  await mkdir(path.dirname(settings.workspace), { recursive: true })
  const target = path.join(path.dirname(settings.workspace), "private")
  await mkdir(target)
  await symlink(target, settings.workspace)
  const create = vi.fn(async () => fakeVm())
  const sandbox = new GondolinSandbox(settings, create)
  await expect(sandbox.run("read", undefined, 5, async () => {})).rejects.toThrow("symlink")
  expect(create).not.toHaveBeenCalled()
  expect(guestPath("../../.telegramagent/admin.sqlite")).toBe("/.telegramagent/admin.sqlite")
  expect(guestPath("~/file")).toBe("/root/file")
})

it("uses Gondolin's actual host provider to reject escaping symlinks", async () => {
  const settings = await options()
  await mkdir(settings.workspace)
  await writeFile(path.join(path.dirname(settings.workspace), "outside"), "private fixture")
  await symlink("../outside", path.join(settings.workspace, "escape"))
  const provider = new RealFSProvider(settings.workspace)
  await expect(provider.open("/escape", "r")).rejects.toThrow()
})

it("closes the whole VM on a command deadline and validates timeouts before creation", async () => {
  const vm = fakeVm()
  const create = vi.fn(async () => vm)
  const sandbox = new GondolinSandbox(await options(), create)
  for (const seconds of [0, -1, Number.POSITIVE_INFINITY, 3_601]) {
    await expect(sandbox.run("bash", undefined, seconds, async () => {})).rejects.toThrow("timeout")
  }
  expect(create).not.toHaveBeenCalled()
  await expect(
    sandbox.run("bash", undefined, 0.03, async (_vm, signal) => {
      await delay(60_000, undefined, { signal })
    }),
  ).rejects.toThrow()
  expect(vm.close).toHaveBeenCalledOnce()
})

it("uses an actual read-only provider for the approved skill, not a writable parent mount", async () => {
  const settings = await options()
  const skill = path.join(path.dirname(settings.workspace), "skill")
  await mkdir(skill)
  await writeFile(path.join(skill, "SKILL.md"), "fixture instructions")
  let captured: VMOptions | undefined
  const sandbox = new GondolinSandbox(
    { ...settings, skills: [{ name: "fixture", filePath: path.join(skill, "SKILL.md") }] },
    async (o) => {
      captured = o
      return fakeVm()
    },
  )
  await sandbox.run("read", undefined, 5, async () => {})
  const provider = captured?.vfs?.mounts?.["/skills/fixture"]
  expect(provider).toBeInstanceOf(ReadonlyProvider)
  await expect(provider?.open("/SKILL.md", "w")).rejects.toThrow()
  expect(await readFile(path.join(skill, "SKILL.md"), "utf8")).toBe("fixture instructions")
})
