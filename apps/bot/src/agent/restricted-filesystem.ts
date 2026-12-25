import { constants, realpathSync, type Stats } from "node:fs"
import { lstat, mkdir, open, opendir, realpath, unlink } from "node:fs/promises"
import path, { posix } from "node:path"
import { type IFileSystem, InMemoryFs, MountableFs, OverlayFs, ReadWriteFs } from "just-bash"

export const workspace = "/workspace"
export const maxFileBytes = 20_000_000

export interface CanvasMount {
  id: string
  root: string
}

interface Mount {
  mountPoint: string
  root: string
}

/** Only trusted setup creates this description. Workers reconstruct their own mounts from it. */
export interface MountSpec {
  workspace: Mount
  canvas?: Mount
  skills: Mount[]
}

function denied(): never {
  throw Object.assign(new Error("EACCES: restricted filesystem access denied"), { code: "EACCES" })
}

function within(parent: string, file: string) {
  return file === parent || file.startsWith(`${parent}/`)
}

async function lookup(file: string) {
  try {
    return await lstat(file)
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  }
}

async function directory(root: string, create: boolean) {
  if (!path.isAbsolute(root) || path.resolve(root) !== root || root === "/") denied()
  // macOS exposes temporary directories through these system aliases.
  if (process.platform === "darwin" && (within("/var", root) || within("/tmp", root)))
    root = `/private${root}`
  let current = "/"
  for (const name of root.slice(1).split("/")) {
    current = path.join(current, name)
    let entry = await lookup(current)
    if (!entry && create) {
      try {
        await mkdir(current, { mode: 0o700 })
        continue
      } catch (error) {
        // Another command can create the same workspace before either acquires its lease.
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
        entry = await lstat(current)
      }
    }
    if (!entry?.isDirectory()) denied()
  }
  return realpath(root)
}

export function isSkillName(name: string) {
  return /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,255}$/.test(name)
}

export async function createMountSpec(
  root: string,
  skills: readonly { name: string; filePath: string }[],
): Promise<MountSpec> {
  try {
    const writable = { mountPoint: workspace, root: await directory(root, true) }
    const mounts: Mount[] = []
    for (const { name, filePath } of skills) {
      if (!isSkillName(name) || path.basename(filePath) !== "SKILL.md") denied()
      const mountPoint = `/skills/${name}`
      const root = await directory(path.dirname(filePath), false)
      if (
        [writable, ...mounts].some(
          (other) =>
            other.mountPoint === mountPoint || within(other.root, root) || within(root, other.root),
        )
      )
        denied()
      const entry = await lstat(path.join(root, "SKILL.md"))
      if (!entry.isFile() || entry.nlink !== 1) denied()
      mounts.push({ mountPoint, root })
    }
    return { workspace: writable, skills: mounts }
  } catch {
    throw new Error("Invalid Native workspace directory or Skill mount")
  }
}

/** Never add a request's private tree to the chat's shared mount description. */
export async function withCanvasMount(
  spec: MountSpec,
  { id, root }: CanvasMount,
): Promise<MountSpec> {
  try {
    if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) denied()
    const canonical = await directory(root, false)
    if (
      [spec.workspace, ...spec.skills].some(
        (other) => within(other.root, canonical) || within(canonical, other.root),
      )
    )
      denied()
    return { ...spec, canvas: { mountPoint: `/threejs/${id}`, root: canonical } }
  } catch {
    throw new Error("Invalid Native canvas mount")
  }
}

export function writableMount(spec: MountSpec, file: string) {
  if (within(workspace, file)) return spec.workspace
  if (spec.canvas && within(spec.canvas.mountPoint, file)) return spec.canvas
  return undefined
}

function mountFor(spec: MountSpec, file: string) {
  const writable = writableMount(spec, file)
  if (writable) return writable
  return spec.skills.find(({ mountPoint }) => within(mountPoint, file))
}

/** Resolve Pi paths without ever using the process cwd or walking above a mount. */
export function virtualPath(spec: MountSpec, input: string) {
  if (!input || input.includes("\0") || input.includes("\\") || /\p{Surrogate}/u.test(input))
    denied()
  const file = input.startsWith("/") ? input : `${workspace}/${input}`
  const mount = mountFor(spec, file)
  if (!mount) denied()
  const parts: string[] = []
  for (const part of file.slice(mount.mountPoint.length).split("/")) {
    if (part === "..") {
      if (!parts.pop()) denied()
    } else if (part && part !== ".") parts.push(part)
  }
  return posix.join(mount.mountPoint, ...parts)
}

function checkEntry(entry: Stats) {
  if (!entry.isDirectory() && !(entry.isFile() && entry.nlink === 1)) denied()
}

// Backend recursive operations can access descendants without calling our wrapper again.
async function checkTree(directory: string) {
  for await (const item of await opendir(directory)) {
    const child = path.join(directory, item.name)
    const entry = await lstat(child)
    checkEntry(entry)
    if (entry.isDirectory()) await checkTree(child)
  }
}

async function inspect(spec: MountSpec, file: string, tree = false) {
  const mount = mountFor(spec, file)
  if (!mount || file !== virtualPath(spec, file)) denied()
  let target = mount.root
  if ((await realpath(target)) !== target) denied()
  let entry: Stats | undefined = await lstat(target)
  if (!entry.isDirectory()) denied()
  for (const part of file.slice(mount.mountPoint.length).split("/")) {
    if (!part) continue
    if (entry && !entry.isDirectory())
      throw Object.assign(new Error("ENOTDIR: not a directory"), { code: "ENOTDIR" })
    target = path.join(target, part)
    entry = await lookup(target)
    if (entry) checkEntry(entry)
  }
  if (tree && entry?.isDirectory()) await checkTree(target)
  return { target, entry }
}

export async function fileStat(spec: MountSpec, file: string) {
  return (await inspect(spec, file)).entry
}

export async function createPrivateFile(
  spec: MountSpec,
  file: string,
  bytes: string | Uint8Array,
  signal?: AbortSignal,
) {
  if (!writableMount(spec, file)) denied()
  const { target } = await inspect(spec, file)
  signal?.throwIfAborted()
  const handle = await open(target, "wx", 0o600)
  try {
    await handle.writeFile(bytes, { signal })
    signal?.throwIfAborted()
  } catch (error) {
    await unlink(target).catch(() => {})
    throw error
  } finally {
    await handle.close()
  }
}

export async function openForRead(spec: MountSpec, file: string) {
  const { target, entry } = await inspect(spec, file)
  if (!entry) throw Object.assign(new Error("File not found"), { code: "ENOENT" })
  if (entry.isDirectory()) throw Object.assign(new Error("Is a directory"), { code: "EISDIR" })
  const handle = await open(
    target,
    constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
  )
  try {
    const opened = await handle.stat()
    if (
      !opened.isFile() ||
      opened.nlink !== 1 ||
      opened.dev !== entry.dev ||
      opened.ino !== entry.ino
    )
      denied()
    if (opened.size > maxFileBytes)
      throw Object.assign(new Error("File too large"), { code: "EFBIG" })
    return handle
  } catch (error) {
    await handle.close()
    throw error
  }
}

/** MountableFs routes /skills/name/file as /file. The overlay must therefore start at /. */
export function createFilesystem(spec: MountSpec): IFileSystem {
  // Revalidate before a worker constructs backends that canonicalize roots at startup.
  const writable = spec.canvas ? [spec.workspace, spec.canvas] : [spec.workspace]
  for (const { root } of [...writable, ...spec.skills]) {
    if (realpathSync(root) !== root) denied()
  }
  const base = new InMemoryFs({}, { maxTotalBytes: 64 * 1024 * 1024 })
  base.mkdirSync("/tmp", { recursive: true })
  const fs = new MountableFs({
    base,
    mounts: [
      ...writable.map(({ mountPoint, root }) => ({
        mountPoint,
        filesystem: new ReadWriteFs({
          root,
          maxFileReadSize: maxFileBytes,
          maxCopySize: maxFileBytes,
        }),
      })),
      ...spec.skills.map(({ mountPoint, root }) => ({
        mountPoint,
        filesystem: new OverlayFs({
          root,
          mountPoint: "/",
          readOnly: true,
          maxFileReadSize: maxFileBytes,
        }),
      })),
    ],
  })
  async function checked(input: string, write = false, tree = false) {
    const file = posix.resolve(workspace, input)
    if (write && !writableMount(spec, file) && !within("/tmp", file)) denied()
    if (mountFor(spec, file)) {
      try {
        await inspect(spec, file, tree)
      } catch {
        denied()
      }
    } else if (tree && !within("/tmp", file)) denied()
    return file
  }
  const noLinks = async () => denied()
  // Shell layout initialization is synchronous and must only populate memory.
  const view: IFileSystem & Pick<InMemoryFs, "mkdirSync" | "writeFileSync"> = {
    mkdirSync: base.mkdirSync.bind(base),
    writeFileSync: base.writeFileSync.bind(base),
    resolvePath: fs.resolvePath.bind(fs),
    getAllPaths: fs.getAllPaths.bind(fs),
    readFile: async (p, options) => fs.readFile(await checked(p), options),
    readFileBuffer: async (p) => fs.readFileBuffer(await checked(p)),
    readFileBytes: async (p) => fs.readFileBytes(await checked(p)),
    stat: async (p) => fs.stat(await checked(p)),
    lstat: async (p) => fs.lstat(await checked(p)),
    exists: async (p) => fs.exists(await checked(p)),
    realpath: async (p) => fs.realpath(await checked(p)),
    readdir: async (p) => fs.readdir(await checked(p)),
    readdirWithFileTypes: async (p) => fs.readdirWithFileTypes(await checked(p)),
    writeFile: async (p, data, options) => fs.writeFile(await checked(p, true), data, options),
    appendFile: async (p, data, options) => fs.appendFile(await checked(p, true), data, options),
    createExclusive: async (p, options) => fs.createExclusive(await checked(p, true), options),
    mkdir: async (p, options) => fs.mkdir(await checked(p, true), options),
    chmod: async (p, mode) => fs.chmod(await checked(p, true), mode),
    utimes: async (p, atime, mtime) => fs.utimes(await checked(p, true), atime, mtime),
    rm: async (p, options) => fs.rm(await checked(p, true, options?.recursive), options),
    cp: async (from, to, options) =>
      fs.cp(await checked(from, false, true), await checked(to, true, true), options),
    mv: async (from, to) => fs.mv(await checked(from, true, true), await checked(to, true, true)),
    link: noLinks,
    symlink: noLinks,
    readlink: noLinks,
  }
  return view
}
