// Run a locally built production agent with a network-isolated stand-in for Node.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const image = process.argv[2]
assert.ok(image, "Pass a local Docker image built with --target agent")
const project = `sumire-agent-check-${randomUUID()}`
const cwd = mkdtempSync(join(tmpdir(), "sumire-agent-"))
const docker = (...args) =>
  execFileSync("docker", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim()
const compose = (...args) => docker("compose", "-p", project, "-f", "compose.yaml", ...args)

try {
  mkdirSync(join(cwd, "scripts"))
  copyFileSync("scripts/init-bridge.mjs", join(cwd, "scripts/init-bridge.mjs"))
  copyFileSync("compose.yaml", join(cwd, "compose.yaml"))
  writeFileSync(join(cwd, ".env"), "BOT_ADMIN_ID=42\n")
  const config = JSON.parse(
    compose("--profile", "three-projects", "config", "--format", "json", "--no-path-resolution"),
  )
  const { agent, sumire, "bridge-init": init } = config.services
  delete agent.build
  agent.image = image
  // Keep the production probe, dependencies, token mount and private network.
  delete sumire.build
  delete sumire.security_opt
  delete sumire.ports
  sumire.networks = { bridge: null }
  sumire.image = init.image
  sumire.entrypoint = [
    "node",
    "-e",
    "require('node:http').createServer((_,res)=>res.end('ok')).listen(17465)",
  ]
  sumire.volumes = sumire.volumes.filter((mount) => mount.source === "bridge-token")
  sumire.healthcheck.interval = "2s"
  sumire.healthcheck.start_period = "4s"
  delete config.services["three-projects"]
  config.networks = { bridge: config.networks.bridge }
  config.volumes = {
    "agent-state": config.volumes["agent-state"],
    "bridge-token": config.volumes["bridge-token"],
  }
  writeFileSync(join(cwd, "compose.yaml"), JSON.stringify(config))
  function probe() {
    compose(
      "up",
      "-d",
      "--no-build",
      "--pull",
      "never",
      "--force-recreate",
      "--wait",
      "--wait-timeout",
      "30",
    )
    return compose(
      "exec",
      "-T",
      "sumire",
      "node",
      "--input-type=module",
      "-e",
      `
      import { readFileSync } from 'node:fs'
      import { createHash } from 'node:crypto'
      const response = await fetch('http://agent:8787/ready', {signal: AbortSignal.timeout(3000)})
      if (response.status !== 401) process.exit(1)
      console.log(createHash('sha256').update(readFileSync('/run/bridge/token')).digest('hex'))
    `,
    )
  }
  assert.equal(probe(), probe())
  console.log("Production worker authenticated readiness and persistent token verified")
} finally {
  compose("down", "--remove-orphans")
  const volumes = docker("volume", "ls", "-q", "--filter", `name=^${project}_`)
  if (volumes) docker("volume", "rm", ...volumes.split("\n"))
  rmSync(cwd, { recursive: true })
}
