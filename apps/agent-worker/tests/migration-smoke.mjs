// From the repository root: node --import tsx apps/agent-worker/tests/migration-smoke.mjs
// Uses only a disposable container, a loopback port and synthetic SQLite data.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { build } from "esbuild"
import { migrateChat } from "../../bot/src/agent/bridge/migration.ts"
import { createSource } from "../../bot/tests/workerd-migration-fixture.ts"

const image =
  "cloudflare/workerd:1.20261214.1@sha256:dd4e8f3865c868bab854bd87c7c391bd05593c2865bf95d6ff8e03944318098a"
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 30000 }).trim()
const directory = await mkdtemp(join(tmpdir(), "sumire-migration-"))
const app = join(directory, "app")
const file = join(directory, "session.sqlite")
const marker = join(directory, "agent-state.json")
let container
try {
  await mkdir(app)
  const inline = Buffer.alloc(9 * 1024 * 1024, 42).toString("base64")
  const digest = createHash("sha256").update(inline).digest("hex")
  const { checkpoint } = await createSource(file, { image: inline })
  await build({
    stdin: {
      contents: `
      import {DurableObject} from "cloudflare:workers"
      import {migrateChat,isMigrated} from "../src/migration.ts"
      import {largeRows} from "../src/large-rows.ts"
      import {createHash} from "node:crypto"
      import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context"
      import {openDurableObjectSqliteStorage} from "@earendil-works/pi-durable/storage/sqlite/cloudflare"
      export default { fetch(request,env) { return env.CHATS.getByName("fixture").fetch(request) } }
      export class Chat extends DurableObject {
        async fetch(request) {
          const storage=this.ctx.storage
          const path=new URL(request.url).pathname
          if(path!=="/") {
            const pi=await openDurableObjectSqliteStorage(largeRows(storage))
            try {
              const {entry}=await pi.entry(Number(path.slice(1)),context)
              const data=entry.model[0].content[0].data
              let copy
              if(request.method==="PUT") {
                copy=await pi.mintId()
                const result=await pi.commit([[{type:"entry",value:{...entry,id:copy}}]],()=>{},context)
                if(result.kind!=="stored") throw new Error("Pi entry write failed")
              }
              return Response.json({copy,digest:createHash("sha256").update(data).digest("hex")})
            } finally { await pi.close(context) }
          }
          if(request.method==="GET") return Response.json(isMigrated(storage))
          return Response.json(await migrateChat(storage,await request.json()))
        }
      }`,
      resolveDir: import.meta.dirname,
    },
    bundle: true,
    format: "esm",
    target: "es2023",
    platform: "browser",
    conditions: ["workerd", "worker"],
    external: ["cloudflare:*", "node:*"],
    outfile: join(app, "index.js"),
  })
  await writeFile(
    join(app, "config.capnp"),
    `using Workerd = import "/workerd/workerd.capnp";
  const config :Workerd.Config = (
    sockets = [(name = "http", address = "*:8787", http = (), service = "agent")],
    services = [
      (name = "agent", worker = (
        modules = [(name = "index.js", esModule = embed "index.js")],
        compatibilityDate = "2026-12-01", compatibilityFlags = ["nodejs_compat"],
        bindings = [(name = "CHATS", durableObjectNamespace = "Chat")],
        durableObjectNamespaces = [(className = "Chat", uniqueKey = "migration-smoke", enableSql = true)],
        durableObjectStorage = (localDisk = "state")
      )),
      (name = "state", disk = (path = "/home/nonroot", writable = true))
    ]
  );`,
  )
  container = docker(
    "run",
    "-d",
    "--pull=never",
    "--cap-drop=ALL",
    "-p",
    "127.0.0.1::8787",
    "-v",
    `${app}:/app:ro`,
    "--entrypoint",
    "/usr/local/bin/workerd",
    image,
    "serve",
    "/app/config.capnp",
  )
  let url
  async function ready(expected) {
    url = `http://${docker("port", container, "8787/tcp")}`
    for (let i = 0; i < 50; i++) {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) }).catch(
        () => undefined,
      )
      if (response?.ok) {
        assert.equal(await response.json(), expected)
        return
      }
      await sleep(100)
    }
    throw new Error("Migration worker did not start")
  }
  const call = async (data) => {
    const body = JSON.stringify(data)
    assert.ok(Buffer.byteLength(body) < 256 * 1024)
    const response = await fetch(url, { method: "POST", body, signal: AbortSignal.timeout(5000) })
    if (!response.ok) throw new Error(`Worker failure ${response.status}: ${await response.text()}`)
    return response.json()
  }
  await ready(false)
  await assert.rejects(
    migrateChat(
      file,
      async (data) => {
        const result = await call(data)
        if (data.last === false) throw new Error("lost fragment ACK")
        return result
      },
      marker,
    ),
    /lost fragment ACK/,
  )
  docker("restart", "-t", "1", container)
  await ready(false)
  await migrateChat(file, call, marker)
  docker("restart", "-t", "1", container)
  await ready(true)
  await migrateChat(file, call, marker)
  const result = await fetch(`${url}/${checkpoint}`, { method: "PUT" })
  assert.equal(result.status, 200)
  const saved = await result.json()
  assert.equal(saved.digest, digest)
  assert.ok(saved.copy > checkpoint)
  docker("restart", "-t", "1", container)
  await ready(true)
  assert.deepEqual(await (await fetch(`${url}/${saved.copy}`)).json(), { digest })
  console.log("SQLite migration, fragment resume and 12 MiB inline image Pi commit/reboot passed")
} catch (error) {
  if (container) console.error(docker("logs", "--tail", "20", container))
  throw error
} finally {
  if (container) docker("rm", "-fv", container)
  await rm(directory, { recursive: true, force: true })
}
