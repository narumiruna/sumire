import { existsSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = fileURLToPath(new URL("../../..", import.meta.url))
const minimumVersion = "26.15.1"

describe("Node.js runtime baseline", () => {
  it("requires a patched Node.js version in the root and every workspace", async () => {
    const manifests = ["package.json"]
    for (const parent of ["apps", "packages"]) {
      const entries = await readdir(path.join(root, parent), { withFileTypes: true })
      manifests.push(
        ...entries
          .filter(
            (entry) =>
              entry.isDirectory() &&
              existsSync(path.join(root, parent, entry.name, "package.json")),
          )
          .map((entry) => `${parent}/${entry.name}/package.json`),
      )
    }
    for (const manifest of manifests) {
      const json = JSON.parse(await readFile(path.join(root, manifest), "utf8"))
      expect(json.engines.node, manifest).toBe(`>=${minimumVersion}`)
    }
    const comparison = process.versions.node.localeCompare(minimumVersion, "en", { numeric: true })
    expect(comparison).toBeGreaterThanOrEqual(0)
  })

  it("requires patched Node.js 26 releases in every workflow", async () => {
    for (const file of ["ci.yml", "e2e.yml", "publish.yml"]) {
      const workflow = await readFile(path.join(root, ".github/workflows", file), "utf8")
      const setups = workflow.match(/uses: actions\/setup-node@/g) ?? []
      expect(setups.length, file).toBeGreaterThan(0)
      expect(workflow.match(/node-version: \S+/g), file).toEqual(
        setups.map(() => `node-version: ^${minimumVersion}`),
      )
    }
  })

  it("uses the patched Node.js images for Docker builds and the agent host", async () => {
    const dockerfile = await readFile(path.join(root, "Dockerfile"), "utf8")
    const images = [...dockerfile.matchAll(/^FROM (node:\S+)/gm)].map((match) => match[1])
    expect(images).toHaveLength(6)
    const debian = `node:${minimumVersion}-bookworm-slim`
    expect(images.filter((image) => image === debian)).toHaveLength(5)
    expect(images).toContain(`node:${minimumVersion}-alpine3.24`)
    const compose = await readFile(path.join(root, "apps/agent-worker/compose.yaml"), "utf8")
    expect(compose).toContain(`image: ${debian}@sha256:`)
  })
})
