import { createReadStream } from "node:fs"
import { mkdir, readdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { build } from "vite"

const native = process.argv.at(-1) === "--native"
const root = native ? path.join(process.cwd(), "input") : "/input"
const outputDir = native ? process.cwd() : "/tmp"
const result = path.join(outputDir, "result")
const worker = import.meta.dirname
const dependency = `${worker}/node_modules/three/`
const [maxFiles, maxBytes, maxPath] = process.argv.slice(2, 5).map(Number)
if (![maxFiles, maxBytes, maxPath].every((value) => Number.isSafeInteger(value) && value > 0))
  throw new Error("Invalid build limits")
const namePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u
const paths = new Map()
let total = 0

async function* bounded(chunks) {
  for await (const chunk of chunks) {
    total += Buffer.byteLength(chunk)
    if (total > maxBytes) {
      process.exitCode = 11
      throw new Error("Artifact limit exceeded")
    }
    yield chunk
  }
}

async function add(file, chunks) {
  if (
    file.length > maxPath ||
    !file.split("/").every((name) => namePattern.test(name)) ||
    paths.has(file)
  ) {
    throw new Error("Invalid artifact path")
  }
  if (paths.size >= maxFiles) {
    process.exitCode = 11
    throw new Error("Artifact limit exceeded")
  }
  const dest = path.join(result, file)
  await mkdir(path.dirname(dest), { recursive: true })
  const before = total
  await writeFile(dest, bounded(chunks))
  paths.set(file, total - before)
}

async function publicAssets(dir, parent = "") {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error) => {
    if (!parent && error.code === "ENOENT") return []
    throw error
  })
  for (const entry of entries) {
    const from = path.join(dir, entry.name)
    const file = `${parent}${entry.name}`
    if (entry.isDirectory()) await publicAssets(from, `${file}/`)
    else if (entry.isFile()) {
      await add(file, createReadStream(from, { highWaterMark: 256 * 1024 }))
    } else throw new Error("Invalid public asset")
  }
}

function allowedModule(id) {
  const file = path.normalize(id.split(/[?#]/u, 1)[0])
  return (
    file === `${root}/index.html` || file.startsWith(`${root}/src/`) || file.startsWith(dependency)
  )
}

try {
  const output = await build({
    root,
    configFile: false,
    envDir: false,
    base: "./",
    logLevel: "silent",
    cliShortcuts: false,
    css: { postcss: { plugins: [] }, transformer: "postcss" },
    resolve: { tsconfigPaths: false },
    build: {
      write: false,
      copyPublicDir: false,
      outDir: result,
      sourcemap: false,
      modulePreload: { polyfill: false },
      assetsInlineLimit: 0,
    },
    plugins: [
      {
        name: "sumire-locked-modules",
        enforce: "pre",
        async resolveId(id, importer, options) {
          if (id.startsWith("\0")) return
          const three =
            id === "three" || /^three\/(?:addons|examples\/jsm)\/[a-zA-Z0-9/_-]+\.js$/u.test(id)
          if (!three && !id.startsWith("/") && !id.startsWith("./") && !id.startsWith("../")) {
            this.error("Only Three.js and local project imports are supported")
          }
          const found = await this.resolve(id, three ? `${worker}/build.mjs` : importer, {
            ...options,
            skipSelf: true,
          })
          if (found && !found.external && allowedModule(found.id)) return found
          this.error("Import is outside the project or could not be resolved")
        },
        load(id) {
          if (!id.startsWith("\0") && !allowedModule(id))
            this.error("Module is outside the project")
        },
      },
    ],
  })
  const bundles = Array.isArray(output) ? output : [output]
  for (const bundle of bundles) {
    for (const item of bundle.output) {
      await add(item.fileName, [item.type === "chunk" ? item.code : item.source])
    }
  }
  await publicAssets(`${root}/public`)
  const files = [...paths.keys()].sort().map((file) => [file, paths.get(file)])
  await writeFile(path.join(outputDir, "files.json"), JSON.stringify(files))
} catch {
  process.exitCode ??= 10
}
