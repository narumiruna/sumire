import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import test from "node:test"

const root = new URL("../", import.meta.url)

function workspaceFiles(...names) {
  const paths = ["apps", "packages"].flatMap((directory) =>
    names.map((name) => `:(glob)${directory}/**/${name}`),
  )
  return execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--", ...paths],
    {
      cwd: root,
      encoding: "utf8",
    },
  ).trim()
}

test("keeps Biome configuration at the repository root", () => {
  assert.ok(existsSync(new URL("biome.json", root)), "Missing root biome.json")
  const overrides = workspaceFiles("biome.json", "biome.jsonc")
  assert.equal(
    overrides,
    "",
    `Move workspace Biome configuration to the root biome.json:\n${overrides}`,
  )
})

test("uses the root package-lock.json as the only npm workspace lockfile", () => {
  assert.ok(existsSync(new URL("package-lock.json", root)), "Missing root package-lock.json")
  assert.ok(
    !existsSync(new URL("npm-shrinkwrap.json", root)),
    "Root npm-shrinkwrap.json overrides package-lock.json",
  )
  const lockfiles = workspaceFiles("package-lock.json", "npm-shrinkwrap.json")
  assert.equal(
    lockfiles,
    "",
    `Use only the root package-lock.json, not workspace lockfiles:\n${lockfiles}`,
  )
})
