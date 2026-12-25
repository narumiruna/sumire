import type { Tx } from "@earendil-works/pi-durable"
import { threeSceneUrl } from "@narumitw/sumire-contracts/three-scenes"
import { openCanvasTool, unpublishSceneTool } from "@narumitw/sumire-pi-threejs"
import type { Logger } from "../../logging.js"
import { type SceneStore, SceneStoreError } from "../../scenes/store.js"
import { unpublishSceneToolName } from "../../three-projects/types.js"
import type { OpenCanvas } from "./live-canvas.js"
import { livePendingRequest } from "./live-pending.js"
import { type PendingResponse, replySceneId, SceneConversationDoc, sceneTopicKey } from "./state.js"

async function selectedScene(tx: Tx, pending: PendingResponse) {
  const admission = pending.sceneAdmission
  if (!admission || pending.openingCanvas) return undefined
  if (pending.canvasId) return pending.canvasId
  if (pending.replyCanvasId) return pending.replyCanvasId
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

export function createOpenCanvasTool(open: OpenCanvas) {
  return openCanvasTool(async (api, context) => {
    try {
      const canvas = await open(api, context)
      return canvas
        ? {
            canvasId: canvas.id,
            url: canvas.url,
            canvasRevision: canvas.revision,
            workspacePath: `/threejs/${canvas.id}`,
          }
        : "unavailable"
    } catch (error) {
      if (!(error instanceof SceneStoreError)) throw error
      return error.code === "quota" ? "quota" : "unavailable"
    }
  })
}

export function createUnpublishSceneTool(
  store: SceneStore,
  origin: string,
  chatId: number,
  authorize: (name: string) => void,
  logger: Logger,
) {
  return unpublishSceneTool(async (url, api, context) => {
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
    try {
      const record = await api.commit(async (tx) => {
        const request = await livePendingRequest(tx, api)
        requestId = request?.requestId
        const actor = request?.sceneAdmission
        if (!request || !actor) return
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
        return
      }
      log("completed", record.revision)
      return { id: record.id, url: threeSceneUrl(origin, record.id) }
    } catch (error) {
      if (error instanceof SceneStoreError) {
        log("rejected")
        return
      }
      log(context.abortSignal?.aborted ? "cancelled" : "error")
      throw error
    }
  })
}
