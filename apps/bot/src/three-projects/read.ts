import { isUtf8 } from "node:buffer"
import type { ReadProjectInput, ReadProjectResult } from "@narumitw/sumire-pi-threejs"
import { readArtifactFile, readManifest } from "@narumitw/sumire-three-projects/artifacts"
import type { ProjectSource } from "@narumitw/sumire-three-projects/types"

const pageBytes = 16 * 1024
const pageEntries = 32

export function readProjectPage(
  input: ReadProjectInput,
  release: { canvasId: string; revision: number; stage: "checkpoint" | "final" },
  dir: string,
  manifest: string,
  source?: ProjectSource,
): ReadProjectResult {
  const tree = input.tree ?? (source ? "source" : "published")
  if (tree === "source" && !source)
    return { error: "No saved source for this revision. Use tree: published to inspect the build." }
  const metadata = { ...release, tree, projectPath: source?.projectPath ?? null }
  const entries =
    tree === "source" && source
      ? source.files.map(({ path, content }) => ({
          path,
          size: Buffer.byteLength(content),
          content,
        }))
      : readManifest(dir, manifest)
  const offset = input.offset ?? 0
  if (!input.path) {
    if (offset >= entries.length) return { error: "Invalid file listing offset." }
    const files = entries
      .slice(offset, offset + pageEntries)
      .map(({ path, size }) => ({ path, size }))
    const nextOffset = offset + files.length
    return { ...metadata, files, ...(nextOffset < entries.length && { nextOffset }) }
  }
  const entry = entries.find(({ path }) => path === input.path)
  if (!entry) return { error: "No such file in this tree. List files first." }
  if (!("content" in entry) && !/\.(?:html|m?js|css|json|svg|gltf)$/iu.test(entry.path))
    return { error: "Only text files can be read." }
  if (entry.size > 4 * 1024 * 1024) return { error: "Text file exceeds the 4 MiB read limit." }
  const bytes = "content" in entry ? Buffer.from(entry.content) : readArtifactFile(dir, entry)
  if (!isUtf8(bytes) || bytes.includes(0)) return { error: "Only UTF-8 text files can be read." }
  const continuation = (index: number) => ((bytes[index] ?? 0) & 0xc0) === 0x80
  if (offset > bytes.length || continuation(offset)) return { error: "Invalid text offset." }
  let end = Math.min(offset + pageBytes, bytes.length)
  while (continuation(end)) end--
  return {
    ...metadata,
    file: { path: entry.path, content: bytes.toString("utf8", offset, end) },
    ...(end < bytes.length && { nextOffset: end }),
  }
}
