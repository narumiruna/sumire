import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const project = `sumire-probe-${randomBytes(8).toString("hex")}`
const dir = await mkdtemp(join(tmpdir(), project))
const compose = (...args) =>
  execFileSync("docker", ["compose", "-p", project, "-f", "compose.yaml", ...args], {
    cwd: dir,
    encoding: "utf8",
    stdio: args[0] === "ps" ? ["ignore", "pipe", "inherit"] : "inherit",
    timeout: 120000,
  })
const agentId = () => {
  const id = compose("ps", "--quiet", "agent").trim()
  assert.ok(id, "Expected a running workerd agent")
  return id
}
const probe = (phase) => compose("exec", "-T", "host", "node", "/app/probe.mjs", phase)

try {
  // Only the two read-only bind mounts leave this private, disposable directory.
  const token = randomBytes(32).toString("hex")
  for (const service of ["host", "agent"]) {
    await mkdir(join(dir, service))
    await chmod(join(dir, service), 0o755)
    await writeFile(join(dir, service, "token"), token)
    await chmod(join(dir, service, "token"), 0o444)
  }
  await copyFile("compose.yaml", join(dir, "compose.yaml"))
  for (const [source, target] of [
    ["config.capnp", "agent/config.capnp"],
    ["dist/index.js", "agent/index.js"],
    ["dist/host.mjs", "host/host.mjs"],
    ["probe.mjs", "host/probe.mjs"],
  ]) {
    await copyFile(source, join(dir, target))
    await chmod(join(dir, target), 0o444)
  }
  try {
    compose("up", "-d")
    probe("before")
    const original = agentId()
    compose("kill", "-s", "SIGKILL", "agent")
    // A plain start can return without starting the just-killed agent.
    compose("up", "--no-deps", "--force-recreate", "--wait", "--wait-timeout", "10", "agent")
    assert.notEqual(agentId(), original, "Compose did not replace the workerd agent")
    probe("after")
  } catch (error) {
    compose("logs", "--tail=30")
    throw error
  } finally {
    compose("down", "--volumes")
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
