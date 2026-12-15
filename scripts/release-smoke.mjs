// Disposable Docker integration test: no live checkout, bot, token, network or git commit.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const project = `sumire-check-${randomUUID()}`
const home = mkdtempSync(join(tmpdir(), "sumire-snapshot-"))
const cwd = join(home, project)
const store = join(home, ".local/state/sumire", project)
const old = "a".repeat(40)
const next = "b".repeat(40)
const env = {
  HOME: home,
  DOCKER_CONFIG: process.env.DOCKER_CONFIG ?? join(homedir(), ".docker"),
  PATH: `${home}:${process.env.PATH}`,
}
function run(command, ...args) {
  return execFileSync(command, args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim()
}
const docker = (...args) => run("docker", ...args)
const release = (...args) =>
  run(process.execPath, fileURLToPath(new URL("./release.mjs", import.meta.url)), ...args)
const compose = (...args) => docker("compose", "-p", project, "-f", "compose.yaml", ...args)
const pin = readFileSync("compose.yaml", "utf8").match(/node:26-bookworm-slim@sha256:[a-f0-9]+/)[0]
const images = []
try {
  mkdirSync(cwd)
  mkdirSync(store, { recursive: true, mode: 0o700 })
  writeFileSync(
    join(home, "git"),
    `#!/bin/sh
case "$1" in
  rev-parse) echo ${old} ;;
  status) exit 0 ;;
  archive) tar -cf "$4" compose.yaml ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o700 },
  )
  writeFileSync(
    join(cwd, "compose.yaml"),
    `services:
  sumire:
    image: ${pin}
    network_mode: none
    init: true
    environment:
      SYNTHETIC: 'literal$$value'
    entrypoint: [node, -e, "process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000)"]
    volumes:
      - state:/snapshot
volumes:
  state:
`,
  )
  const approve = (line) => writeFileSync(join(store, "approval"), line, { mode: 0o600 })
  approve(`${next} first-install`)
  release("backup", next)
  compose("up", "-d", "--pull", "never", "--wait")
  const id = docker("inspect", "-f", "{{.Image}}", compose("ps", "-q", "sumire"))
  compose("exec", "-T", "sumire", "sh", "-c", "echo original > /snapshot/session.sqlite-wal")
  approve(`${next} ${old} ${id} drained-and-reconciled`)
  const reference = release("backup", next).match(/Snapshot reference: (\S+) (\w+)/)
  const [, snapshot, digest] = reference
  const backup = join(store, snapshot)
  const metadata = JSON.parse(readFileSync(join(backup, "manifest.json"), "utf8"))
  images.push(...Object.keys(metadata.images))
  assert.throws(() => release("backup", next)) // One-use gate.
  assert.throws(() => release("verify", snapshot, "0".repeat(64)))
  compose("start")
  compose("exec", "-T", "sumire", "sh", "-c", "echo changed > /snapshot/session.sqlite-wal")
  assert.throws(() => release("rollback", snapshot, digest, "--reconciled"))
  release("stop")
  release("rollback", snapshot, digest, "--reconciled")
  assert.equal(compose("exec", "-T", "sumire", "head", "/snapshot/session.sqlite-wal"), "original")
  assert.equal(compose("exec", "-T", "sumire", "printenv", "SYNTHETIC"), "literal$value")
  assert.equal(docker("inspect", "-f", "{{.Image}}", compose("ps", "-q", "sumire")), id)
  writeFileSync(join(backup, "state.tar"), "damaged")
  assert.throws(() => release("verify", snapshot, digest), /Corrupt archive/)
  console.log("Verified isolated stop, snapshot, tamper rejection and matching-image rollback")
} finally {
  compose("down", "--remove-orphans")
  const volumes = docker("volume", "ls", "-q", "--filter", `name=^${project}[-_]`)
  if (volumes) docker("volume", "rm", ...volumes.split("\n"))
  for (const image of images) docker("image", "rm", image)
  rmSync(home, { recursive: true })
}
