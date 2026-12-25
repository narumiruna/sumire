import type { Context } from "@earendil-works/chord/context"
import type { ToolExecutionApi } from "@earendil-works/pi-durable"
import { threeSceneUrl } from "@narumitw/sumire-contracts/three-scenes"
import type { Logger } from "../../logging.js"
import type { SceneOwner, SceneStore } from "../../scenes/store.js"
import type { ThreeProjectStore } from "../../three-projects/store.js"
import { liveCanvasToolNames } from "../../three-projects/types.js"
import { canvasActor, resolveCanvas } from "./canvas-target.js"
import { livePendingRequest } from "./live-pending.js"
import { activeProjectRetry, SceneBindingDoc, sceneStatusKey } from "./state.js"

export type SendCanvas = (
  owner: SceneOwner,
  sourceMessageId: number,
  url: string,
  id: string,
  signal?: AbortSignal,
) => Promise<number>

export function liveCanvas(
  scenes: SceneStore,
  origin: string,
  chatId: number,
  authorize: (name: string) => void,
  send: SendCanvas,
  logger: Logger,
  store: ThreeProjectStore,
) {
  return async (api: ToolExecutionApi, context: Context) => {
    const start = performance.now()
    let requestId: string | undefined
    let denied = false
    const log = (step: string, outcome: string, reason?: string) => {
      const details = {
        "event.name": "three.canvas.delivery",
        "pi.tool_call_id": api.callId,
        "pi.request_id": requestId,
        "three.step": step,
        "three.duration_ms": Math.round(performance.now() - start),
        "operation.outcome": outcome,
        "three.reason": reason,
      }
      try {
        if (outcome === "error") logger.warn("Live canvas delivery failed", details)
        else logger.info("Live canvas delivery", details)
      } catch {
        // Diagnostics cannot change a send claim or receipt.
      }
    }
    const check = () => {
      context.abortSignal?.throwIfAborted()
      denied = true
      for (const name of liveCanvasToolNames) authorize(name)
      denied = false
    }
    let step = "admission"
    try {
      const plan = await api.commit(async (tx) => {
        const request = await livePendingRequest(tx, api)
        requestId = request?.requestId
        if (
          !request ||
          request.projectPreview ||
          request.projectCheckpoint ||
          request.projectPublication
        )
          return
        const projectOwner = canvasActor(request, chatId)
        if (!projectOwner) return
        const source = request.delivery.sourceMessageId
        const ref = request.projectRetryReference
        const retry = ref && (await activeProjectRetry(tx, projectOwner, ref))
        if (ref && !retry) return
        const reuse = request.replyCanvasId && (!request.projectAdmission?.projectId || ref)
        const linked = reuse ? resolveCanvas(request, chatId, store, scenes) : undefined
        if (reuse && !linked) return
        const creator = linked?.owner ?? projectOwner
        const owner = { ...creator, topicId: creator.topicId ?? null }
        request.openingCanvas = true
        check()
        log("admission", "accepted")
        const existing = request.canvasId ?? linked?.id ?? (retry ? retry.canvasId : undefined)
        step = "open"
        try {
          const record = existing
            ? scenes.readOwned(owner, existing)
            : scenes.openCanvas(owner, `canvas:${ref ?? source}`)
          if (record?.status !== "published") return
          const id = record.id
          const receipt = scenes.canvasDelivery(owner, id)
          if (receipt === "sending" || (receipt === undefined && !scenes.claimCanvas(owner, id)))
            return
          return { owner, id, receipt, source, requestId: request.requestId }
        } catch (error) {
          // Commit the pending target even on quota or storage failure.
          // A later build in this turn must never select an older canvas.
          return { error }
        }
      }, context)
      if (!plan) {
        log(step, "rejected", "unavailable")
        return
      }
      if ("error" in plan) throw plan.error
      const { owner, id, source, receipt } = plan
      log("ready", receipt === undefined ? "created" : "reused")
      let messageId = receipt
      if (messageId === undefined) {
        // The persistent send claim precedes Telegram I/O. A lost acknowledgement must
        // never cause a second send or publish on an unbound canvas.
        step = "send"
        check()
        messageId = await send(owner, source, threeSceneUrl(origin, id), id, context.abortSignal)
        step = "receipt"
        scenes.bindCanvas(owner, id, messageId)
      }
      const key = sceneStatusKey(owner, messageId)
      const record = await api.commit(async (tx) => {
        const request = await livePendingRequest(tx, api)
        if (request?.requestId !== plan.requestId) return
        const binding = await tx.doc(SceneBindingDoc, key, null)
        check()
        const current = scenes.readOwned(owner, id)
        if (current?.status !== "published") return
        delete request.openingCanvas
        request.canvasId = id
        binding.sceneId = id
        if (!request.sceneIds?.includes(id))
          request.sceneIds = [...(request.sceneIds ?? []), id].slice(0, 2)
        return { id, url: threeSceneUrl(origin, id), revision: current.revision }
      }, context)
      log("receipt", record ? "delivered" : "cancelled")
      return record
    } catch (error) {
      if (denied) log(step, "rejected", "permission_denied")
      else log(step, context.abortSignal?.aborted ? "cancelled" : "error")
      context.abortSignal?.throwIfAborted()
      if (step === "open") throw error
      return
    }
  }
}

export type OpenCanvas = ReturnType<typeof liveCanvas>
