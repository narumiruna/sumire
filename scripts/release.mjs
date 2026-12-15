import { spawnSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import {
  closeSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"

// Run from the deployed checkout. Never log inspect/config output (it contains credentials).
const project = basename(process.cwd())
const root = join(homedir(), ".local/state/sumire", project)
const label = `label=com.docker.compose.project=${project}`
const revision = /^[a-f0-9]{40}$/
const imageId = /^sha256:[a-f0-9]{64}$/

function check(ok, message) {
  if (!ok) throw new Error(message)
}

function run(program, args, stdio = "pipe") {
  const result = spawnSync(program, args, { stdio, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
  check(result.status === 0, `${program} ${args[0]} failed`)
  return result.stdout?.trim()
}

const docker = (...args) => run("docker", args)
const compose = (file, ...args) =>
  docker(
    "compose",
    "-p",
    project,
    "--env-file",
    "/dev/null",
    "-f",
    file,
    "--profile",
    "three-projects",
    ...args,
  )
const containers = (...args) => docker("ps", "-q", "--filter", label, ...args)

export function approve(approval, target, previous, image) {
  check(revision.test(target), "Invalid release revision")
  if (previous) check(revision.test(previous) && imageId.test(image), "Invalid previous release")
  const expected = previous
    ? `${target} ${previous} ${image} drained-and-reconciled`
    : `${target} first-install`
  check(approval.trim() === expected, "Missing or mismatched maintenance approval")
}

export function checkImages(images, inspect) {
  for (const [tag, id] of Object.entries(images)) {
    check(imageId.test(id) && inspect(tag) === id, "Rollback image identity mismatch")
  }
}

export async function checksum(file) {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest("hex")
}

function inspectProject() {
  const ids = containers("-a")
  if (!ids) return {}
  const services = {}
  for (const info of JSON.parse(docker("inspect", ...ids.split("\n")))) {
    const labels = info.Config.Labels
    const service = labels["com.docker.compose.service"]
    check(!services[service], "Multiple containers for one service")
    services[service] = info
  }
  return services
}

function stop() {
  const services = inspectProject()
  // Ingress and the RPC host must go down before workerd.
  for (const name of ["sumire", "agent", "three-projects", "bridge-init"]) {
    const info = services[name]
    if (info?.State.Running) docker("stop", "--time", "120", info.Id)
  }
  check(!containers(), "Project still running")
}

// Only the matching bot image runs tar. No RPC, bot entrypoint, network or host bind.
function archive(image, volume, path, operation) {
  const save = operation === "create"
  const readonly = operation === "extract" ? "" : ",readonly"
  const file = openSync(path, save ? "wx" : "r")
  try {
    run(
      "docker",
      [
        "run",
        "--rm",
        "--pull=never",
        "-i",
        "--network=none",
        "--read-only",
        "--user=0",
        "--security-opt=no-new-privileges",
        "--entrypoint=tar",
        "--mount",
        `type=volume,src=${volume},dst=/snapshot,volume-nocopy${readonly}`,
        image,
        "--numeric-owner",
        `--${operation}`,
        "-C",
        "/snapshot",
        "-f",
        "-",
        ...(save ? ["."] : []),
      ],
      save ? ["ignore", file, "pipe"] : [file, "ignore", "pipe"],
    )
  } finally {
    closeSync(file)
  }
}

function requireStopped(volumes) {
  check(!containers(), "Stop both services before restore")
  for (const { name } of Object.values(volumes)) {
    check(!docker("ps", "-q", "--filter", `volume=${name}`), "Volume is still in use")
  }
}

// Never overwrite live or migrated volumes. Verify by extracting, comparing and
// resolving the actual standalone Compose file, with no service startup.
async function restore(id, digest, start = false) {
  check(/^[a-f0-9-]{36}$/.test(id) && /^[a-f0-9]{64}$/.test(digest), "Invalid snapshot reference")
  const dir = join(root, id)
  const manifest = join(dir, "manifest.json")
  check((await checksum(manifest)) === digest, "Wrong manifest digest")
  const { version, commit, target, config, images, hashes } = JSON.parse(
    readFileSync(manifest, "utf8"),
  )
  if (start) check(revision.test(target), "Evidence archives cannot authorize rollback")
  check(
    version === 1 && config.name === project && revision.test(commit),
    "Wrong project or version",
  )
  const volumes = Object.keys(config.volumes)
  for (const file of ["source.tar", "images.tar", ...volumes.map((v) => `${v}.tar`)]) {
    check((await checksum(join(dir, file))) === hashes[file], `Corrupt archive: ${file}`)
  }
  if (start) requireStopped(config.volumes)
  docker("image", "load", "-q", "-i", join(dir, "images.tar"))
  const verifyImages = () =>
    checkImages(images, (tag) => docker("image", "inspect", "-f", "{{.Id}}", tag))
  verifyImages()
  const work = mkdtempSync(join(root, "restore-"))
  const copies = []
  try {
    run("tar", ["-xpf", join(dir, "source.tar"), "-C", work])
    for (const key of volumes) {
      const volume = docker("volume", "create", `${project}-restore-${randomUUID()}`)
      copies.push(volume)
      for (const op of ["extract", "compare"]) {
        archive(config.services.sumire.image, volume, join(dir, `${key}.tar`), op)
      }
      config.volumes[key] = { name: volume, external: true }
    }
    const file = join(work, "restore.json")
    // Preserve literal dollars from the old effective environment, not the new .env.
    writeFileSync(
      file,
      JSON.stringify(config).replaceAll("$", () => "$$"),
      { flag: "wx" },
    )
    compose(file, "config", "-q")
    if (start) {
      check(!containers(), "Project restarted during restore")
      verifyImages()
      console.log(`Retain private rollback directory: ${work}`)
      try {
        compose(
          file,
          "up",
          "-d",
          "--no-build",
          "--pull",
          "never",
          "--force-recreate",
          "--remove-orphans",
          "--wait",
          "--wait-timeout",
          "180",
        )
        const running = inspectProject()
        for (const [name, service] of Object.entries(config.services)) {
          check(running[name]?.Image === service.image, "Unexpected restored container image")
        }
      } catch (error) {
        stop()
        throw error
      }
    }
  } finally {
    if (!start) {
      rmSync(work, { recursive: true })
      if (copies.length) docker("volume", "rm", ...copies)
    }
  }
}

function deployment(services, id) {
  const config = JSON.parse(
    compose(
      "compose.yaml",
      "config",
      "--format",
      "json",
      "--no-env-resolution",
      "--no-path-resolution",
    ),
  )
  const images = {}
  if (!services["three-projects"]?.State.Running) delete config.services["three-projects"]
  for (const [name, service] of Object.entries(config.services)) {
    const info = services[name]
    check(
      info?.Config.Labels["com.docker.compose.project.working_dir"] === process.cwd(),
      "Missing service or non-standard checkout",
    )
    for (const mount of service.volumes ?? []) {
      if (mount.type !== "volume") continue
      const actual = info.Mounts.find((m) => m.Destination === mount.target)
      check(actual?.Name === config.volumes[mount.source].name, "Unexpected state volume")
    }
    // Capture the effective environment. The previous workflow removed its .env.
    service.environment = info.Config.Env ?? []
    delete service.env_file
    delete service.build
    service.pull_policy = "never"
    // Compose starts the immutable image ID. The unique tag is only a GC root.
    service.image = info.Image
    images[`sumire-rollback:${id}-${name}`] = info.Image
  }
  return { config, images }
}

// Only the workflow backup consumes an approval. The operator can also preserve
// an already stopped, failed release for reconciliation, never for auto-start.
async function backup(target) {
  const gate = join(root, "approval")
  let approval
  if (target !== undefined) {
    const stat = lstatSync(gate)
    check(stat.isFile() && !(stat.mode & 0o077), "Expected a private approval file")
    approval = readFileSync(gate, "utf8")
  }
  const services = inspectProject()
  const volumes = docker("volume", "ls", "-q", "--filter", `name=^${project}_`)
    .split("\n")
    .filter((v) => v.startsWith(`${project}_`))
  const id = randomUUID()
  if (!Object.keys(services).length) {
    check(target !== undefined && !volumes.length, "Missing owner or existing volumes")
    approve(approval, target)
    renameSync(gate, join(root, `${id}.used`))
    return
  }
  const commit = run("git", ["rev-parse", "HEAD"])
  if (target !== undefined) {
    approve(approval, target, commit, services.sumire?.Image)
    check(
      services.sumire.State.Running,
      "Expected the previous owner; investigate partial deployment",
    )
  } else {
    check(!containers(), "Stop the project before preserving evidence")
  }
  const { config, images } = deployment(services, id)
  check(Boolean(services.agent) === Boolean(config.services.agent), "Worker topology mismatch")
  const sources = ["instructions", "skills", "mcp.json", "apps/bot/resources/chromium", "scripts"]
  check(
    !run("git", ["status", "--porcelain", "--ignored", "--", "compose.yaml", ...sources]),
    "Uncommitted deployment resources",
  )
  const expected = Object.values(config.volumes).map((v) => v.name)
  check(
    expected.length === volumes.length && expected.every((v) => volumes.includes(v)),
    "Missing or unexpected project volumes",
  )
  const dir = join(root, id)
  mkdirSync(dir)
  if (target !== undefined) renameSync(gate, join(dir, "approval.used"))
  stop()
  requireStopped(config.volumes)
  for (const info of Object.values(services)) {
    if (info.State.Running)
      check(
        ["0", "143"].includes(docker("inspect", "-f", "{{.State.ExitCode}}", info.Id)),
        "Unclean shutdown; reconcile before proceeding",
      )
  }
  run("git", ["archive", "--format=tar", "-o", join(dir, "source.tar"), commit])
  for (const [tag, image] of Object.entries(images)) docker("image", "tag", image, tag)
  docker("image", "save", "-o", join(dir, "images.tar"), ...Object.keys(images))
  const hashes = {}
  for (const [key, { name }] of Object.entries(config.volumes)) {
    docker("volume", "inspect", name)
    archive(services.sumire.Image, name, join(dir, `${key}.tar`), "create")
    hashes[`${key}.tar`] = await checksum(join(dir, `${key}.tar`))
  }
  for (const file of ["source.tar", "images.tar"]) hashes[file] = await checksum(join(dir, file))
  const manifest = join(dir, "manifest.json")
  writeFileSync(manifest, JSON.stringify({ version: 1, commit, target, config, images, hashes }))
  const digest = await checksum(manifest)
  console.log(`Snapshot reference: ${id} ${digest}`)
  await restore(id, digest)
  requireStopped(config.volumes)
  console.log("Offline restore verified")
}

async function main([command, ...args]) {
  process.umask(0o077)
  check(/^[a-z0-9][a-z0-9_-]*$/.test(project), "Use the standard Compose project directory")
  if (command === "stop" && !args.length) return stop()
  check(existsSync(root) && !(lstatSync(root).mode & 0o077), "Missing private release directory")
  if (command === "backup" && args.length === 1) return backup(args[0])
  if (command === "preserve" && !args.length) return backup()
  if (command === "verify" && args.length === 2) return restore(...args)
  if (command === "rollback" && args.length === 3 && args[2] === "--reconciled") {
    return restore(args[0], args[1], true)
  }
  throw new Error(
    "Expected backup TARGET_SHA | stop | preserve | verify ID DIGEST | rollback ID DIGEST --reconciled",
  )
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
