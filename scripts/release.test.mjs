import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import test from "node:test"
import { initialize } from "./init-bridge.mjs"
import { approve, checkImages, checksum } from "./release.mjs"

function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), "sumire-test-"))
  t.after(() => rmSync(directory, { recursive: true }))
  return directory
}

test("bridge token persists across starts and is never silently replaced", (t) => {
  const directory = temporary(t)
  const path = join(directory, "token")
  initialize(directory)
  const token = readFileSync(path, "utf8")
  assert.match(token, /^[a-f0-9]{64}$/)
  initialize(directory)
  assert.equal(readFileSync(path, "utf8"), token)
  const other = temporary(t)
  initialize(other)
  assert.notEqual(readFileSync(join(other, "token"), "utf8"), token)
  const invalid = temporary(t)
  writeFileSync(join(invalid, "token"), "truncated")
  assert.throws(() => initialize(invalid), /Invalid bridge credential/)
})

test("maintenance approval binds both revisions, old image and drained state", () => {
  const target = "a".repeat(40)
  const previous = "b".repeat(40)
  const image = `sha256:${"c".repeat(64)}`
  const installation = `${target} first-install`
  const upgrade = `${target} ${previous} ${image} drained-and-reconciled`
  approve(installation, target)
  approve(upgrade, target, previous, image)
  assert.throws(() => approve(installation, target, previous, image))
  assert.throws(() => approve(upgrade, previous, target, image))
  assert.throws(() => approve(upgrade, target, previous, "sumire:local"))
  assert.throws(() => approve(upgrade.split(" drained")[0], target, previous, image))
})

test("every retained image must match its immutable ID", () => {
  const images = { bot: `sha256:${"c".repeat(64)}`, agent: `sha256:${"d".repeat(64)}` }
  checkImages(images, (tag) => images[tag])
  assert.throws(() => checkImages(images, () => images.bot), /identity mismatch/)
  assert.throws(() => checkImages({ bot: "sumire:local" }, () => "sumire:local"))
})

test("rollback requires explicit reconciliation before any Docker command", (t) => {
  const cwd = temporary(t)
  mkdirSync(join(cwd, ".local/state/sumire", basename(process.cwd())), {
    recursive: true,
    mode: 0o700,
  })
  const result = spawnSync(process.execPath, ["scripts/release.mjs", "rollback", "id", "digest"], {
    env: { HOME: cwd, PATH: cwd },
    encoding: "utf8",
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /rollback ID DIGEST --reconciled/)
  assert.doesNotMatch(result.stderr, /docker/)
})

test("archive verification detects changes, including WAL bytes", async (t) => {
  const file = join(temporary(t), "state.tar")
  writeFileSync(file, "SQLite\0WAL")
  const before = await checksum(file)
  writeFileSync(file, "SQLite\0")
  assert.notEqual(await checksum(file), before)
})

test("the workerd migration branch can deploy only by manual dispatch", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8")
  const guard = workflow.match(/^ {4}if: >-\n((?: {6}.+\n)+)/m)?.[1]
  assert.equal(
    guard?.trim().replace(/\s+/g, " "),
    [
      "startsWith(github.ref, 'refs/tags/@narumitw/sumire@') ||",
      "(github.event_name == 'workflow_dispatch' &&",
      "(github.ref == 'refs/heads/main' || github.ref == 'refs/heads/narumi/feat/workerd-agent-runtime'))",
    ].join(" "),
  )
})

test("deployment backs up the previous checkout before replacing mounts or building", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8")
  const phases = [
    "path: .candidate",
    'node .candidate/scripts/release.mjs backup "$GITHUB_SHA"',
    "- name: Checkout repository",
    "- name: Prepare environment file",
    "docker compose build",
    "trap 'node scripts/release.mjs stop'",
    "--force-recreate --wait",
    "docker image prune",
  ]
  let index = -1
  for (const phase of phases) {
    const next = workflow.indexOf(phase)
    assert.ok(next > index, phase)
    index = next
  }
  assert.match(workflow, /cancel-in-progress: false/)
})

test("only RPC peers have a read-only credential; agent has no bot environment or published ports", () => {
  const compose = readFileSync("compose.yaml", "utf8")
  const agent = compose.split("\n  agent:\n")[1].split("\n  sumire:\n")[0]
  assert.match(agent, /networks: \[bridge\]/)
  assert.match(agent, /agent-state:\/data/)
  assert.match(agent, /service_completed_successfully/)
  assert.doesNotMatch(agent, /ports:|env_file:|environment:|\/app\/.telegramagent/)
  assert.equal(compose.match(/bridge-token:\/run\/bridge:ro/g).length, 2)
  assert.match(compose, /bridge:\n {4}internal: true/)
  const dockerfile = readFileSync("Dockerfile", "utf8")
  const runtime = dockerfile.split(" AS agent\n")[1].split("\nFROM ")[0]
  const pin = readFileSync("apps/agent-worker/compose.yaml", "utf8").match(
    /cloudflare\/workerd:\S+/,
  )[0]
  assert.ok(dockerfile.includes(`FROM ${pin} AS agent`))
  assert.match(runtime, /agent\.capnp/)
  assert.doesNotMatch(runtime, /index\.js|config\.capnp|host\.mjs|fixture/)
})
