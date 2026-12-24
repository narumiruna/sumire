import type { Context } from "@earendil-works/chord/context"
import type { ToolExecutionApi } from "@earendil-works/pi-durable"
import { threeSceneUrl } from "@narumitw/sumire-contracts/three-scenes"
import type { Logger } from "../../logging.js"
import type { SceneOwner, SceneStore } from "../../scenes/store.js"
import { liveCanvasToolNames, validProjectOwner } from "../../three-projects/types.js"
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
        const actor = request?.sceneAdmission
        const project = request?.projectAdmission
        if (
          !actor ||
          !project ||
          request.projectPreview ||
          request.projectCheckpoint ||
          request.projectPublication ||
          actor.userId !== project.userId ||
          actor.topicId !== (project.topicId ?? null)
        )
          return
        const owner = { chatId, userId: actor.userId, topicId: actor.topicId }
        const projectOwner = { ...owner, topicId: owner.topicId ?? undefined }
        if (!validProjectOwner(projectOwner)) return
        const source = request.delivery.sourceMessageId
        if (!Number.isSafeInteger(source) || source <= 0) return
        request.openingCanvas = true
        const ref = request.projectRetryReference
        const retry = ref && (await activeProjectRetry(tx, projectOwner, ref))
        if (ref && !retry) return
        check()
        log("admission", "accepted")
        const existing = request.canvasId ?? (retry ? retry.canvasId : undefined)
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
