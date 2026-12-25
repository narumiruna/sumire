import { AsyncLocalStorage } from "node:async_hooks"
import { lstat, mkdir, realpath } from "node:fs/promises"
import path from "node:path"
import type { Context } from "@earendil-works/chord/context"
import {
  type Harness,
  section,
  type ToolExecutionApi,
  type ToolRegistration,
} from "@earendil-works/pi-durable"
import { threeSceneIdSchema } from "@narumitw/sumire-contracts/three-scenes"
import type { SceneStore } from "../../scenes/store.js"
import type { ThreeProjectStore } from "../../three-projects/store.js"
import { liveCanvasToolNames } from "../../three-projects/types.js"
import type { CanvasMount } from "../restricted-filesystem.js"
import { resolveCanvas } from "./canvas-target.js"
import { livePendingRequest, placedRequest } from "./live-pending.js"
import { OutboxDoc } from "./state.js"

/** Only the bot sees the parent directory. The sandbox gets one checked child, never a root supplied by Pi. */
async function prepareDirectory(parent: string, id: string) {
  if (!threeSceneIdSchema.safeParse(id).success) throw new Error("Invalid canvas ID")
  const root = path.join(parent, id)
  for (const directory of [parent, root]) {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    if (!(await lstat(directory)).isDirectory()) throw new Error("Invalid canvas directory")
  }
  return realpath(root)
}

export function createCanvasWorkspaces(
  parent: string,
  chatId: number,
  store: ThreeProjectStore,
  scenes: SceneStore,
  harness: () => Harness,
  authorize: (name: string) => void,
) {
  const scope = new AsyncLocalStorage<CanvasMount | undefined>()
  const check = () => {
    for (const name of liveCanvasToolNames) authorize(name)
  }

  // Demand the same attribution as a live build. Nested coding calls have their own
  // Durable task slots, even when several scripts execute in sibling reply forks.
  async function acquire(api: ToolExecutionApi, context: Context, expectedId?: string) {
    const mode = expectedId ? "build" : "edit"
    for (;;) {
      context.abortSignal?.throwIfAborted()
      const result = await api.commit(async (tx) => {
        const pending = await livePendingRequest(tx, api, true)
        if (!pending) return
        const canvas = resolveCanvas(pending, chatId, store, scenes)
        if (!canvas || (expectedId && expectedId !== canvas.id)) return
        check()
        if (pending.canvasLease && pending.canvasLease.id !== canvas.id) return
        // Pure builds can overlap (publication still checks the revision). Coding holds
        // the canvas exclusively across tool calls until the native input settles.
        if (pending.canvasLease?.mode !== "edit") {
          // Drop a shared claim before upgrading so two builds can both request edits.
          delete pending.canvasLease
          for (const other of (await tx.doc(OutboxDoc)).pending) {
            const lease = other.canvasLease
            if (lease?.id !== canvas.id || (mode === "build" && lease.mode === "build")) continue
            const holder = await tx.submissionByRequest(other.conversationId, other.requestId)
            if (holder?.status === "placed") return { waitFor: holder.id }
          }
          pending.canvasLease = { id: canvas.id, mode }
        }
        return { canvas }
      }, context)
      if (!result) return
      if (result.waitFor !== undefined) {
        const holder = await harness().submission(result.waitFor, context)
        if (!holder) throw new Error("Canvas editor is unavailable")
        await holder.wait(context)
        continue
      }
      const { id, owner } = result.canvas
      const root = await prepareDirectory(parent, id)
      context.abortSignal?.throwIfAborted()
      check()
      if (
        !scenes.publicCanvas(id) ||
        typeof scenes.canvasDelivery({ ...owner, topicId: owner.topicId ?? null }, id) !== "number"
      )
        throw new Error("Canvas is no longer available")
      return { id, root }
    }
  }

  return {
    acquire,
    current() {
      const mount = scope.getStore()
      if (mount) {
        check()
        if (!scenes.publicCanvas(mount.id)) throw new Error("Canvas is no longer available")
      }
      return mount
    },
    coding(tool: ToolRegistration): ToolRegistration {
      return {
        ...tool,
        async execute(args, api, context) {
          const mount = await acquire(api, context)
          authorize(tool.name)
          const execute = () => tool.execute(args, api, context)
          return scope.run(mount, execute)
        },
      }
    },
    section: section("canvas_workspace", async ({ conversationId }, context) => {
      return harness().commit(async (tx) => {
        const pending = await placedRequest(tx, conversationId)
        const canvas = pending && resolveCanvas(pending, chatId, store, scenes)
        if (!canvas) return
        const root = `/threejs/${canvas.id}`
        const role =
          canvas.owner.userId === pending?.projectAdmission?.userId ? "creator" : "collaborator"
        return [
          `The requester is the ${role}. This request selects only ${root}/. Check for unpublished edits before writing. Build with path ${root}. Do not open another canvas for an edit.`,
          "Your answer stays linked to this canvas even without a build. For follow-ups, including creator confirmation, ask users to reply directly to this answer in the same chat and topic. Do not require the original canvas message.",
          "If a published canvas has an empty directory, copy verified original source and assets only when the current requester is the creator and explicitly confirms the copy. Never import a published bundle or overwrite working files from a snapshot.",
        ].join(" ")
      }, context)
    }),
  }
}

export type CanvasWorkspaces = ReturnType<typeof createCanvasWorkspaces>
