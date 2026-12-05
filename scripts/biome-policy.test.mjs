import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import test from "node:test"

const root = new URL("../", import.meta.url)

test("keeps Biome configuration at the repository root", () => {
  assert.ok(existsSync(new URL("biome.json", root)), "Missing root biome.json")
  const overrides = execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ":(glob)apps/**/biome.json",
      ":(glob)apps/**/biome.jsonc",
      ":(glob)packages/**/biome.json",
      ":(glob)packages/**/biome.jsonc",
    ],
    { cwd: root, encoding: "utf8" },
  ).trim()
  assert.equal(
    overrides,
    "",
    `Move workspace Biome configuration to the root biome.json:\n${overrides}`,
  )
})
