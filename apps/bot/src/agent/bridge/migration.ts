import { randomUUID } from "node:crypto"
import { link, open, readFile, rename, rm } from "node:fs/promises"
import { dirname } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { packets, preflight } from "./migration-source.js"
import { recovery } from "./wire.js"

const markerSchema = z.strictObject({
  version: z.literal(1),
  id: z.uuid(),
  source: z.hash("sha256").nullable(),
  session: z.string().min(1).max(256).nullable(),
  seal: z.uuid().nullable(),
})
const progress = markerSchema.extend({ next: z.int().nonnegative(), recovery: recovery.optional() })
type Marker = z.infer<typeof markerSchema>

async function readMarker(path: string) {
  try {
    return markerSchema.parse(JSON.parse(await readFile(path, "utf8")))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    return undefined
  }
}

// Persist the import identity before any remote mutation. The worker issues a
// seal only after verification. Once sealed, neither side may start over.
async function persist(path: string, marker: Marker) {
  const temp = `${path}.${randomUUID()}`
  const handle = await open(temp, "wx", 0o600)
  try {
    await handle.writeFile(JSON.stringify(marker))
    await handle.sync()
    if (marker.seal) await rename(temp, path)
    else await link(temp, path)
    const parent = await open(dirname(path), "r")
    try {
      await parent.sync()
    } finally {
      await parent.close()
    }
  } finally {
    await handle.close()
    await rm(temp, { force: true })
  }
}

/** Run offline, before opening the chat. Keep the original SQLite snapshot and
 * the per-chat agent-state.json on the host across deployments. */
export async function migrateChat(
  file: string | undefined,
  call: (data: unknown) => Promise<unknown>,
  markerFile: string,
  prepare?: (id: string, sealed: boolean, source?: DatabaseSync) => void,
) {
  const marker = await readMarker(markerFile)
  const db = file === undefined ? undefined : new DatabaseSync(file, { readOnly: true })
  try {
    const snapshot = db ? await preflight(db) : { source: null, session: null }
    const identity: Marker = marker ?? { version: 1, id: randomUUID(), ...snapshot, seal: null }
    if (snapshot.source !== identity.source || snapshot.session !== identity.session)
      throw new Error("Chat migration source changed")
    if (!marker) await persist(markerFile, identity)
    prepare?.(identity.id, identity.seal !== null, db)
    const send = async (operation: object) => {
      const result = progress.parse(await call({ ...identity, ...operation }))
      if (
        result.id !== identity.id ||
        result.source !== identity.source ||
        result.session !== identity.session
      )
        throw new Error("Chat migration identity mismatch")
      return result
    }
    if (identity.seal) {
      const verified = await send({ op: "verify" })
      if (verified.seal !== identity.seal) throw new Error("Chat migration seal mismatch")
      return verified
    }
    let state = await send({ op: "begin" })
    // A lost reply may cover an entire packet or the final commit. Only the
    // worker's transactionally recorded cursor determines what remains.
    if (!state.seal) {
      let next = 0
      if (db) {
        for (const packet of packets(db)) {
          if (next++ < state.next) continue
          state = await send({ op: "packet", index: next - 1, ...packet })
          if (state.next !== next || state.seal) throw new Error("Invalid migration progress")
        }
      }
      if (next !== state.next) throw new Error("Invalid migration cursor")
      state = await send({ op: "finish", index: next })
      if (!state.seal || state.next !== next) throw new Error("Incomplete migration")
    }
    await persist(markerFile, { ...identity, seal: state.seal })
    return state
  } finally {
    db?.close()
  }
}
