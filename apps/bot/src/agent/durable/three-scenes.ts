import { defineTool, type Tx } from "@earendil-works/pi-durable"
import { threeSceneUrl } from "@narumitw/sumire-contracts/three-scenes"
import { z } from "zod"
import type { Logger } from "../../logging.js"
import { type SceneStore, SceneStoreError } from "../../scenes/store.js"
import {
  openCanvasToolName,
  threeProjectToolName,
  unpublishSceneToolName,
} from "../../three-projects/types.js"
import type { OpenCanvas } from "./live-canvas.js"
import { livePendingRequest } from "./live-pending.js"
import { type PendingResponse, replySceneId, SceneConversationDoc, sceneTopicKey } from "./state.js"

async function selectedScene(tx: Tx, pending: PendingResponse) {
  const admission = pending.sceneAdmission
  if (!admission || pending.openingCanvas) return undefined
  if (pending.canvasId) return pending.canvasId
  if (admission.selection.kind === "private") {
    const { sceneIds } = await tx.doc(
      SceneConversationDoc,
      pending.conversationId,
      sceneTopicKey(admission.topicId),
      null,
    )
    return sceneIds.length === 1 ? sceneIds[0] : undefined
  }
  return replySceneId(tx, admission)
}

function shareId(origin: string, link: string) {
  try {
    const match = /^\/three\/([a-f0-9]{32})$/.exec(new URL(link).pathname)
    const id = match?.[1]
    return id && link === threeSceneUrl(origin, id) ? id : undefined
  } catch {
    return undefined
  }
}

function failure(text: string) {
  return { output: [{ type: "text" as const, text }], isError: true as const }
}

const openArgs = z.strictObject({})
const unpublishArgs = z.strictObject({ url: z.string().min(1).max(512).optional() })

export function createOpenCanvasTool(open: OpenCanvas) {
  return defineTool({
    name: openCanvasToolName,
    description: `For a new public Three.js project explicitly requested by the current Telegram user, call with {} before writing project files. Sends a blank live canvas, not a finished work. Use ${threeProjectToolName} for all content. Do not open a new canvas for edits or private previews.`,
    parameters: z.toJSONSchema(openArgs, { target: "draft-7" }),
    callers: ["model"],
    replay: "unsafe",
    executionMode: "sequential",
    async execute(args, api, context) {
      if (!openArgs.safeParse(args).success)
        return failure("Opening a canvas takes no arguments. Use {}.")
      try {
        const canvas = await open(api, context)
        if (!canvas)
          return failure("The public canvas was not delivered. Do not build or send another link.")
        return {
          output: [
            {
              type: "text" as const,
              text: `The public canvas link has been delivered. Build the work with ${threeProjectToolName} on this canvas.`,
            },
          ],
        }
      } catch (error) {
        if (!(error instanceof SceneStoreError)) throw error
        return failure(
          error.code === "quota"
            ? "The canvas publication quota was reached."
            : "The public canvas could not be opened.",
        )
      }
    },
  })
}

export function createUnpublishSceneTool(
  store: SceneStore,
  origin: string,
  chatId: number,
  authorize: (name: string) => void,
  logger: Logger,
) {
  const unavailable = () =>
    failure(
      "Reply to the intended Sumire scene or a linked follow-up in its original chat and topic.",
    )
  return defineTool({
    name: unpublishSceneToolName,
    description:
      "At the Telegram creator's explicit request, stop public access to a live canvas and its project files or a legacy scene. Use the bound scene or the exact permanent share URL supplied by its creator in the original chat and topic. Does not delete the scene. An administrator can restore it in the WebUI.",
    parameters: z.toJSONSchema(unpublishArgs, { target: "draft-7" }),
    callers: ["model"],
    replay: "unsafe",
    executionMode: "sequential",
    async execute(args, api, context) {
      let requestId: string | undefined
      const log = (outcome: string, revision?: number) => {
        try {
          logger.info("Scene withdrawal", {
            "event.name": "three.canvas.revision",
            "pi.tool_call_id": api.callId,
            "pi.request_id": requestId,
            "three.step": unpublishSceneToolName,
            "three.revision": revision,
            "operation.outcome": outcome,
          })
        } catch {
          // A logging failure must not cause a committed withdrawal to be replayed.
        }
      }
      const input = unpublishArgs.safeParse(args)
      if (!input.success) {
        log("rejected")
        return failure("Invalid scene tool arguments.")
      }
      try {
        const record = await api.commit(async (tx) => {
          const request = await livePendingRequest(tx, api)
          requestId = request?.requestId
          const actor = request?.sceneAdmission
          if (!request || !actor) return
          const { url } = input.data
          const id = url ? shareId(origin, url) : await selectedScene(tx, request)
          if (!id) return
          context.abortSignal?.throwIfAborted()
          authorize(unpublishSceneToolName)
          return store.unpublish(
            { userId: actor.userId, chatId, topicId: actor.topicId },
            id,
            `${request.requestId}:${api.taskId}`,
          )
        }, context)
        if (record?.status !== "unpublished") {
          log("rejected")
          return unavailable()
        }
        log("completed", record.revision)
        const details = {
          id: record.id,
          status: record.status,
          url: threeSceneUrl(origin, record.id),
        }
        return {
          output: [
            {
              type: "text" as const,
              text: `${JSON.stringify(details)}\nThis scene is not public. An administrator can restore publication at the same URL.`,
            },
          ],
        }
      } catch (error) {
        if (error instanceof SceneStoreError) {
          log("rejected")
          return unavailable()
        }
        log(context.abortSignal?.aborted ? "cancelled" : "error")
        throw error
      }
    },
  })
}
