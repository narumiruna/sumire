import { readFile, writeFile } from "node:fs/promises"

// The root lock owns these versions and integrity checks. Do not copy app packages,
// dev dependencies, peer dependencies, or add a second maintained lockfile.
const lock = JSON.parse(await readFile(process.argv[2], "utf8"))
const manifest = { name: "sumire-three-build", version: "1.0.0", dependencies: {} }
const packages = { "": manifest }
function add(name) {
  const key = `node_modules/${name}`
  if (packages[key]) return
  const entry = lock.packages[key]
  if (!entry?.integrity || !entry.resolved?.startsWith("https://registry.npmjs.org/")) {
    throw new Error(`Expected a registry package pinned by the root lock: ${name}`)
  }
  const { dev, devOptional, peer, ...pinned } = entry
  packages[key] = pinned
  for (const [dependency, range] of Object.entries(entry.dependencies ?? {})) {
    if (lock.packages[`${key}/node_modules/${dependency}`]) {
      throw new Error(`Nested dependencies need separate staging: ${name}, ${dependency}@${range}`)
    }
    add(dependency)
  }
  // Keep all lock entries; npm installs only the optional bindings for this platform.
  for (const dependency of Object.keys(entry.optionalDependencies ?? {})) add(dependency)
}

for (const name of ["vite", "three"]) {
  add(name)
  manifest.dependencies[name] = packages[`node_modules/${name}`].version
}
await writeFile("package.json", JSON.stringify(manifest))
await writeFile("package-lock.json", JSON.stringify({ ...manifest, lockfileVersion: 3, packages }))
