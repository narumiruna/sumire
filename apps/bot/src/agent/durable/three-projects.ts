import {
  buildProjectTool,
  checkpointLimit,
  readProjectTool,
  workerErrorMessages,
} from "@narumitw/sumire-pi-threejs"
import { type ProjectArtifact, threeProjectLimits } from "@narumitw/sumire-three-projects/types"
import {
  projectComponents,
  type ThreeProjectWorker,
  ThreeProjectWorkerError,
} from "@narumitw/sumire-three-projects/worker"
import type { Logger } from "../../logging.js"
import type { SceneStore } from "../../scenes/store.js"
import type { ThreeProjectStore } from "../../three-projects/store.js"
import { traceProjectWorker } from "../../three-projects/telemetry.js"
import {
  liveCanvasToolNames,
  readProjectToolName,
  threeProjectToolName,
  validProjectOwner,
} from "../../three-projects/types.js"
import { completeProjectBinding, reconcilePublication, recordPublication } from "./live-build.js"
import type { OpenCanvas } from "./live-canvas.js"
import { livePendingRequest } from "./live-pending.js"
import { activeProjectRetry, projectRetryKey } from "./state.js"

function failure(error: string) {
  return { error }
}

export function createReadProjectTool(
  store: ThreeProjectStore,
  scenes: SceneStore,
  chatId: number,
  authorize: (tool: string) => void,
) {
  return readProjectTool(async (input, api, context) => {
    return api.commit(async (tx) => {
      const pending = await livePendingRequest(tx, api)
      const admission = pending?.projectAdmission
      const actor = pending?.sceneAdmission
      if (
        !admission ||
        !actor ||
        pending.openingCanvas ||
        pending.projectPublication ||
        actor.userId !== admission.userId ||
        actor.topicId !== (admission.topicId ?? null)
      )
        return
      const owner = { userId: admission.userId, topicId: admission.topicId, chatId }
      if (!validProjectOwner(owner)) return
      const sceneOwner = { ...owner, topicId: actor.topicId }
      context.abortSignal?.throwIfAborted()
      authorize(readProjectToolName)
      try {
        const bound = admission.projectId
          ? store.canvasForProject(owner, admission.projectId)
          : admission.replyToBotMessageId !== undefined
            ? scenes.canvasByMessage(sceneOwner, admission.replyToBotMessageId)
            : undefined
        if (pending.canvasId && bound && pending.canvasId !== bound) return
        const canvasId = pending.canvasId ?? bound
        if (!canvasId) return
        return store.readCanvasProject(sceneOwner, canvasId, scenes, input)
      } catch {
        return { error: "The current project files could not be verified." }
      }
    }, context)
  })
}

export function createThreeProjectTool(
  store: ThreeProjectStore,
  worker: Pick<ThreeProjectWorker, "build" | "preview">,
  workspace: string,
  chatId: number,
  authorize: (tool: string) => void,
  logger: Logger,
  openCanvas?: OpenCanvas,
  scenes?: SceneStore,
  canReadSource?: () => boolean,
) {
  return buildProjectTool(Boolean(openCanvas), threeProjectLimits, async (input, api, context) => {
    let mode = "new"
    let requestId: string | undefined
    let denied = false
    const check = (live = false) => {
      context.abortSignal?.throwIfAborted()
      denied = true
      for (const name of live ? liveCanvasToolNames : [threeProjectToolName]) authorize(name)
      denied = false
    }
    const event = (step: string, outcome: string, reason?: string) => {
      const details = {
        "event.name":
          step === "save" || step === "publish"
            ? "three.project.delivery"
            : "three.project.attempt",
        "pi.tool_call_id": api.callId,
        "pi.request_id": requestId,
        "three.mode": mode,
        "three.step": step,
        "operation.outcome": outcome,
        "three.reason": reason,
      }
      try {
        if (outcome === "error") logger.warn("Three.js project failed", details)
        else logger.info("Three.js project attempt", details)
      } catch {
        // Logging cannot change admission or an already saved draft.
      }
    }
    const rejected = (reason: string, text: string) => {
      event("admission", "rejected", reason)
      return failure(text)
    }
    const signal = context.abortSignal ?? new AbortController().signal
    const { previous: usePrevious, stage } = input
    const checkpoint = stage === "checkpoint"
    let step = "admission"
    try {
      const projectPath = input.path && (projectComponents(input.path).join("/") || ".")
      const selection = await api.commit(async (tx) => {
        const pending = await livePendingRequest(tx, api)
        requestId = pending?.requestId
        const admission = pending?.projectAdmission
        if (!pending || !admission || pending.projectPreview) return undefined
        const owner = { userId: admission.userId, chatId, topicId: admission.topicId }
        if (!validProjectOwner(owner) || pending.openingCanvas) return undefined
        if (pending.projectPublication) {
          await reconcilePublication(tx, pending, store, chatId)
          if (pending.projectPreview) return
          if (pending.projectPublication)
            return rejected(
              "superseded",
              "The canvas changed. Stop and reply to the current canvas.",
            )
        }
        if (checkpoint && (!admission.liveCanvas || !openCanvas))
          return rejected(
            "canvas_unavailable",
            "Checkpoints require an authorized public live canvas.",
          )
        if (
          (checkpoint && pending.projectRollback) ||
          (usePrevious && pending.checkpointTasks?.length)
        )
          return rejected(
            "rollback_conflict",
            "Use a separate request for rollback. Do not combine it with checkpoints.",
          )
        if (pending.projectCheckpoint && pending.projectCheckpoint.path !== projectPath)
          return rejected(
            "path_mismatch",
            "Use the same project directory as the first successful checkpoint.",
          )
        const actor = pending.sceneAdmission
        if (
          admission.liveCanvas &&
          openCanvas &&
          (!actor || actor.userId !== owner.userId || actor.topicId !== (owner.topicId ?? null))
        )
          return undefined
        check()
        // A new work can start in an ordinary reply. Only count a canvas already
        // delivered for this request, not one resolved from a retry or the reply below.
        const openedForNewProject = Boolean(
          admission.liveCanvas &&
            openCanvas &&
            projectPath &&
            pending.canvasId &&
            !pending.projectRetryReference &&
            !pending.projectCheckpoint &&
            !admission.projectId,
        )
        let retry = pending.projectRetryReference
        const retryBinding = retry ? await activeProjectRetry(tx, admission, retry) : undefined
        if (retry !== undefined && !retryBinding) return undefined
        // A creator can fix a failed first build by replying to the original
        // canvas instead of the failure notice. Both replies now target that project.
        if (retryBinding?.canvasId && admission.liveCanvas && openCanvas) {
          const bound = store.targetForCanvas(owner, retryBinding.canvasId)
          if (bound && bound.revision > 0) {
            if (pending.canvasId && pending.canvasId !== retryBinding.canvasId) return
            pending.canvasId = retryBinding.canvasId
            admission.projectId = bound.projectId
            completeProjectBinding(pending, bound.projectId, retryBinding)
            retry = undefined
          }
        }
        // A Telegram reply identifies the owner-bound receipt. Never infer a target from a URL.
        const repliedCanvas =
          openCanvas &&
          !retry &&
          !admission.projectId &&
          admission.replyToBotMessageId !== undefined
            ? scenes?.canvasByMessage(
                { ...owner, topicId: owner.topicId ?? null },
                admission.replyToBotMessageId,
              )
            : undefined
        if (repliedCanvas) {
          if (
            (pending.canvasId && pending.canvasId !== repliedCanvas) ||
            !scenes?.publicCanvas(repliedCanvas)
          )
            return undefined
          pending.canvasId = repliedCanvas
        }
        return {
          requestId: pending.requestId,
          live: admission.liveCanvas,
          openedForNewProject,
          prior: pending.projectCheckpoint && { ...pending.projectCheckpoint },
          repliedCanvas,
          // A retry cannot fall back to standalone publication if a scene grant was revoked.
          canvasId: pending.canvasId ?? retryBinding?.canvasId,
          owner,
          retry,
          reply: admission.projectId ?? admission.replyToBotMessageId,
        }
      }, context)
      if (!selection)
        return rejected(
          "unavailable",
          "A current Telegram request without a finished build is required.",
        )
      if ("error" in selection) return selection
      signal.throwIfAborted()
      const target = selection.prior
        ? store.target(selection.owner, selection.prior.projectId)
        : selection.repliedCanvas
          ? store.targetForCanvas(selection.owner, selection.repliedCanvas)
          : store.target(selection.owner, selection.reply)
      if (selection.prior && target?.revision !== selection.prior.revision)
        return rejected(
          "superseded",
          "Another request updated this project. Stop and reply to the current canvas.",
        )
      mode = usePrevious ? "rollback" : selection.retry ? "retry" : target ? "update" : "new"
      if (selection.retry !== undefined && target)
        return rejected(
          "superseded",
          "Reply to the original canvas or project receipt to update it.",
        )
      if (
        selection.reply !== undefined &&
        !target &&
        selection.retry === undefined &&
        !selection.repliedCanvas &&
        !selection.openedForNewProject
      )
        return rejected(
          "unlinked",
          "Only the creator can update a project. Reply to its original canvas, preview, publication, or linked follow-up in the original chat and topic, or send a new message for a new project.",
        )
      const previous = usePrevious && target ? store.previous(selection.owner, target) : undefined
      if (!projectPath && !previous)
        return rejected(
          "no_previous",
          "Reply to the intended project message to restore an available retained revision.",
        )
      let canvasId = target
        ? store.canvasForProject(selection.owner, target.projectId)
        : selection.canvasId
      if (target && selection.canvasId && selection.canvasId !== canvasId)
        return rejected("canvas_mismatch", "The selected project does not belong to this canvas.")
      if (openCanvas && !target && (!selection.retry || selection.canvasId)) {
        step = "canvas"
        const canvas = await openCanvas(api, context)
        if (!canvas)
          return rejected(
            "canvas_unavailable",
            "The public canvas could not be delivered. Do not start the build or send a replacement link.",
          )
        canvasId = canvas.id
        signal.throwIfAborted()
        check()
      }
      const live = selection.live && canvasId
      if ((checkpoint || selection.prior) && !live)
        return rejected(
          "canvas_unavailable",
          "Checkpoints require an authorized public live canvas.",
        )
      if (live) {
        step = "canvas"
        const actor = { ...selection.owner, topicId: selection.owner.topicId ?? null }
        check(true)
        if (
          !openCanvas ||
          !scenes?.publicCanvas(live) ||
          typeof scenes.canvasDelivery(actor, live) !== "number"
        )
          return rejected(
            "canvas_unavailable",
            "The original public canvas is unavailable. Do not send a replacement link.",
          )
        // Reserve before launching the worker. Failed checkpoint attempts still cost a slot.
        const reservation = await api.commit(async (tx) => {
          const pending = await livePendingRequest(tx, api)
          if (
            pending?.requestId !== selection.requestId ||
            pending.projectPreview ||
            pending.projectPublication ||
            pending.openingCanvas ||
            (pending.canvasId && pending.canvasId !== live)
          )
            return
          check(true)
          if (checkpoint) {
            pending.checkpointTasks ??= []
            const tasks = pending.checkpointTasks
            const task = String(api.taskId)
            if (tasks.includes(task)) return
            if (tasks.length >= checkpointLimit) return "limit"
            tasks.push(task)
          }
          if (usePrevious) pending.projectRollback = true
          pending.projectPublication = {
            key: checkpoint
              ? `${pending.requestId}:checkpoint:${pending.checkpointTasks?.length}`
              : pending.requestId,
            canvasId: live,
            stage,
            ...(target ? { base: target } : {}),
            ...(projectPath ? { path: projectPath } : {}),
          }
          return "reserved"
        }, context)
        if (reservation === "limit") {
          event("admission", "rejected", "checkpoint_limit")
          return { limit: true as const }
        }
        if (!reservation) return rejected("unavailable", "The request is no longer active.")
      }
      event("admission", "accepted")
      step = "worker"
      const includeSource = Boolean(live && canReadSource?.())
      let artifact: ProjectArtifact | undefined
      try {
        artifact = await traceProjectWorker(logger, api.callId, signal, async (report) =>
          projectPath
            ? worker.build(workspace, projectPath, signal, report, includeSource)
            : previous && {
                files: previous,
                ...(await worker.preview(previous, signal, report)),
              },
        )
      } catch (error) {
        if (!signal.aborted)
          await api.commit(async (tx) => {
            const pending = await livePendingRequest(tx, api)
            if (pending?.requestId !== selection.requestId || pending.projectPreview) return
            check()
            delete pending.projectPublication
            if (projectPath && !target && error instanceof ThreeProjectWorkerError)
              pending.projectBuildFailed = true
          }, context)
        throw error
      }
      if (!artifact) return failure("The retained project revision is not available.")
      step = live ? "publish" : "save"
      const result = await api.commit(async (tx) => {
        const pending = await livePendingRequest(tx, api)
        if (pending?.requestId !== selection.requestId || pending.projectPreview)
          return failure("The request is no longer active.")
        // Separate reply forks can finish builds for the same failed first attempt.
        const retry =
          selection.retry !== undefined
            ? await activeProjectRetry(tx, selection.owner, selection.retry)
            : undefined
        if (selection.retry !== undefined && !retry)
          return failure(
            "Another retry already succeeded. Reply to its canvas or project receipt to update it.",
          )
        check()
        const { userId, topicId } = selection.owner
        const actor = { userId, ...(topicId !== undefined ? { topicId } : {}) }
        if (live) {
          const operation = pending.projectPublication
          if (
            !scenes ||
            !operation ||
            operation.stage !== stage ||
            operation.canvasId !== live ||
            pending.openingCanvas ||
            (pending.canvasId && pending.canvasId !== live)
          )
            return failure("The selected canvas changed. No build was published.")
          const release = store.publishCanvas(
            selection.owner,
            target,
            operation.key,
            artifact,
            live,
            scenes,
            () => check(true),
            stage,
            includeSource && canReadSource?.()
              ? usePrevious
                ? "previous"
                : artifact.source
              : undefined,
          )
          const publication = recordPublication(pending, release)
          completeProjectBinding(pending, release.projectId, retry)
          return publication
        }
        const retryKey = retry || pending.projectBuildFailed ? projectRetryKey(pending) : undefined
        const saved = store.save(
          selection.owner,
          target,
          pending.requestId,
          artifact,
          retryKey,
          canvasId,
        )
        pending.projectPreview = { ...actor, id: saved.id, projectId: saved.projectId }
        completeProjectBinding(pending, saved.projectId, retry)
        return { preview: true as const }
      }, context)
      event(step, "error" in result ? "rejected" : "completed")
      return result
    } catch (error) {
      const code = error instanceof ThreeProjectWorkerError ? error.code : "unavailable"
      if (denied) event(step, "rejected", "permission_denied")
      else if (error instanceof ThreeProjectWorkerError && error.busy)
        event(step, "rejected", "busy")
      else event(step, signal.aborted ? "cancelled" : "error", code)
      signal.throwIfAborted()
      if (error instanceof ThreeProjectWorkerError) {
        const asset =
          error.assetKind && error.assetReason
            ? ` Asset: ${error.assetKind} (${error.assetReason}).`
            : ""
        return failure(workerErrorMessages[error.code] + asset)
      }
      if (step === "publish") {
        // A normal answer can acknowledge and remove the outbox before a restart.
        // Check for a committed switch now; never submit the build a second time.
        const recovered = await api
          .commit(async (tx) => {
            const pending = await livePendingRequest(tx, api)
            if (!pending || pending.requestId !== requestId || !pending.projectPublication) return
            check(true)
            if (!scenes?.publicCanvas(pending.projectPublication.canvasId)) return
            return reconcilePublication(tx, pending, store, chatId)
          }, context)
          .catch(() => undefined)
        signal.throwIfAborted()
        if (recovered) return recovered
        return failure(
          "Publication on the original canvas could not be verified. Do not report success or send another link.",
        )
      }
      return failure(
        step === "canvas"
          ? "The public canvas could not be opened. Check access and scene limits."
          : "The project preview could not be saved. Check authorization and project limits, then try again.",
      )
    }
  })
}
