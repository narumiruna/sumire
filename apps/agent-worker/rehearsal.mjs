import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"

// Optional argument: immutable ID of the previous release's runtime-application image.
const previous = process.argv[2]
const imageId = /^sha256:[a-f0-9]{64}$/
if (previous !== undefined) assert.match(previous, imageId)
const root = resolve(import.meta.dirname, "../..")
const current = execFileSync(
  "docker",
  ["build", "--target", "runtime-application", "--quiet", "."],
  {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  },
).trim()
assert.match(current, imageId)
const legacy = previous ?? current
console.log({ legacy, current })

const project = `sumire-rehearsal-${randomBytes(8).toString("hex")}`
const dir = await mkdtemp(join(tmpdir(), project))
const projectArgs = ["compose", "-p", project, "-f", "rehearsal.yaml", "-f", "image.yaml"]
const compose = (...args) =>
  execFileSync("docker", [...projectArgs, ...args], {
    cwd: dir,
    stdio: "inherit",
    timeout: 180_000,
  })
const run = (...args) => compose("exec", "-T", "sumire", ...args)
const fixture = ["node", "apps/bot/tests/helpers/workerd-rehearsal.ts"]
const phase = (name) => run(...fixture, name)

// Keep the host and registry alive while replacing the worker under their existing handles.
async function restartWorker() {
  const child = spawn("docker", [...projectArgs, "exec", "-T", "sumire", ...fixture, "resume"], {
    cwd: dir,
    stdio: ["pipe", "pipe", "inherit"],
    timeout: 180_000,
  })
  const closed = once(child, "close")
  let restarts = 0
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (line !== "RESTART_AGENT") {
        console.log(line)
        continue
      }
      compose("kill", "-s", "SIGKILL", "agent")
      compose("start", "agent")
      child.stdin.write("continue\n")
      if (++restarts === 2) child.stdin.end()
    }
    assert.equal((await closed)[0], 0)
    assert.equal(restarts, 2)
  } finally {
    child.kill()
  }
}
async function start(image) {
  await writeFile(join(dir, "image.yaml"), `services:\n  sumire:\n    image: ${image}\n`)
  compose("up", "-d", "--force-recreate", "sumire")
}

try {
  await mkdir(join(dir, "agent"))
  await writeFile(join(dir, "agent/token"), randomBytes(32).toString("hex"))
  for (const [source, target] of [
    ["rehearsal.yaml", "rehearsal.yaml"],
    ["../bot/tests/helpers/workerd-rehearsal.ts", "workerd-rehearsal.ts"],
    ["agent.capnp", "agent/agent.capnp"],
    ["dist/agent.js", "agent/agent.js"],
  ]) {
    await copyFile(join(import.meta.dirname, source), join(dir, target))
    await chmod(join(dir, target), 0o444)
  }
  await chmod(join(dir, "agent/token"), 0o444)
  try {
    await start(legacy)
    phase("seed")
    // The old writer is gone. Copy all its files, including WAL and the reply index.
    run("cp", "-a", "/experiment/seed", "/experiment/snapshot")
    phase("baseline")
    await start(current)
    compose("up", "-d", "agent")
    assert.throws(() => phase("migrate"), { status: 137 }) // SIGKILL after settlement, before ack
    compose("stats", "--no-stream", "--format", "agent memory: {{.MemUsage}}", "agent")
    // Measure the agent side after the same workload, before adding recovery work.
    execFileSync(
      "docker",
      [
        "run",
        "--rm",
        "--pull=never",
        "--network=none",
        "--read-only",
        "--mount",
        `type=volume,src=${project}_agent-state,dst=/agent-state,readonly,volume-nocopy`,
        "--entrypoint",
        "du",
        current,
        "-sk",
        "/agent-state",
      ],
      { stdio: "inherit", timeout: 10_000 },
    )
    await restartWorker()
    compose("stop", "agent")
    await start(legacy)
    phase("rollback")
    console.log(
      "PASS: isolated production bridge, recovery, policy revocation and snapshot rollback",
    )
  } catch (error) {
    compose("logs", "--tail=30")
    throw error
  } finally {
    // Only the randomly named rehearsal project has these volumes.
    compose("down", "--volumes")
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
