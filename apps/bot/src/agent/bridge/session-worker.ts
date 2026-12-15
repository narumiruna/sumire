import { Buffer } from "node:buffer"
import { randomUUID } from "node:crypto"
import type { AgentSessionEventListener } from "@earendil-works/pi-coding-agent"
import { PROGRESS_TOOL_NAME } from "@narumitw/sumire-progress"
import { AdminError } from "../../admin/error.js"
import type { SessionHandle } from "../session-registry.js"
import {
  maxFrameBytes,
  maxSessionBytes,
  maxSessionMs,
  replacedHeader,
  type SessionFrame,
  type SessionSnapshot,
  type SessionState,
  sessionCallback,
  sessionRequest,
} from "./session.js"

type Owner = SessionHandle & { resumeConversation?(id: number): Promise<SessionHandle> }
type Handler = (op: string, data: unknown, signal: AbortSignal) => Promise<Response>

function state(handle: SessionHandle): SessionState {
  return {
    conversationId: handle.conversationId,
    main: handle.isMainStreaming ?? handle.isStreaming,
    streaming: handle.isStreaming,
    checkpoint: handle.getCheckpoint(),
    passive: handle.recentPassiveContext(),
  }
}

/** One handler per live owner. Disconnection detaches observation only. The
 * outbox, not the HTTP connection, owns an admitted input and its answer. */
export function createSessionHandler(owner: Owner) {
  const instance = randomUUID()
  let revision = 0
  let epoch = 0
  let closed = false
  let inspection: Promise<unknown> | undefined
  const callbacks = new Map<string, (ok: boolean) => void>()
  const observers = new Set<() => void>()
  const children = new Map<number, SessionHandle>()
  const snapshot = (child?: SessionHandle): SessionSnapshot => ({
    instance,
    epoch,
    revision: ++revision,
    sessionId: owner.sessionId,
    owner: state(owner),
    child: child && state(child),
  })

  const invalidate = (close: boolean) => {
    epoch++
    if (close) closed = true
    for (const detach of observers) detach()
    children.clear()
  }
  const handle: Handler = async (op, data, signal) => {
    if (closed || signal.aborted) return new Response(null, { status: 409 })
    if (op === "session.callback") {
      const parsed = sessionCallback.safeParse(data)
      if (!parsed.success || parsed.data.instance !== instance)
        return new Response(null, { status: 400 })
      const complete = callbacks.get(parsed.data.id)
      if (!complete) return new Response(null, { status: 409 })
      complete(parsed.data.ok)
      return new Response(null, { status: 204 })
    }
    if (op === "session.open") {
      const body = Buffer.from(`${JSON.stringify({ type: "done", state: snapshot() })}\n`)
      if (body.length > maxFrameBytes) return new Response(null, { status: 413 })
      return new Response(body, { headers: { "content-type": "application/x-ndjson" } })
    }
    if (op !== "session.call") return new Response(null, { status: 404 })
    const parsed = sessionRequest.safeParse(data)
    if (!parsed.success) return new Response(null, { status: 400 })
    const request = parsed.data
    if (request.sessionId !== owner.sessionId) return new Response(null, { status: 409 })
    if (request.instance !== instance) {
      // Only this pre-dispatch reply permits a new handshake. Never replay a
      // failed or truncated request whose commit status is unknown.
      return new Response(null, { status: 412, headers: { [replacedHeader]: "1" } })
    }
    if (request.epoch !== epoch) return new Response(null, { status: 409 })
    const { call, childId, requestId } = request
    if (
      childId === undefined &&
      request.conversationId !== owner.conversationId &&
      call.method !== "refreshState" &&
      call.method !== "dispose" &&
      call.method !== "abort"
    )
      return new Response(null, { status: 409 })
    if (
      "images" in call &&
      call.images &&
      call.images.reduce(
        (sum, image) => sum + Buffer.byteLength(image.data),
        Buffer.byteLength(call.text),
      ) > maxSessionBytes
    )
      return new Response(null, { status: 413 })
    if (call.method === "abort" || (call.method === "dispose" && childId === undefined))
      invalidate(call.method === "dispose")
    else if (observers.size >= 64) return new Response(null, { status: 429 })

    let controller: ReadableStreamDefaultController<Uint8Array>
    let bytes = 0
    let ended = false
    let unsubscribe: (() => void) | undefined
    let read: AbortController | undefined
    const gates = new Set<string>()
    const finish = () => {
      ended = true
      clearTimeout(timer)
      signal.removeEventListener("abort", detach)
      observers.delete(detach)
      read?.abort()
      unsubscribe?.()
      for (const id of gates) callbacks.get(id)?.(false)
    }
    const detach = () => {
      if (ended) return
      finish()
      controller.error(new DOMException("Session stream closed", "AbortError"))
    }
    const timer = setTimeout(detach, maxSessionMs)
    const stream = new ReadableStream<Uint8Array>({
      start(target) {
        controller = target
      },
      cancel: finish,
    })
    observers.add(detach)
    signal.addEventListener("abort", detach, { once: true })
    const send = (frame: SessionFrame) => {
      if (ended) return
      try {
        const chunk = Buffer.from(`${JSON.stringify(frame)}\n`)
        bytes += chunk.length
        if (bytes > maxSessionBytes || chunk.length > maxFrameBytes) return detach()
        controller.enqueue(chunk)
      } catch {
        detach()
      }
    }
    // The registry needs activity and progress, not transcript entries. A single
    // supported image can exceed the frame limit in a message or tool result.
    const sendEvent: AgentSessionEventListener = (event) => {
      switch (event.type) {
        case "agent_start":
        case "turn_start":
          return send({ type: "event", event })
        case "tool_execution_start":
          return send({ type: "event", event: { ...event, args: undefined } })
        case "tool_execution_end":
          return send({
            type: "event",
            event:
              event.toolName === PROGRESS_TOOL_NAME && !event.isError
                ? event
                : { ...event, result: undefined },
          })
      }
    }
    const gate = (
      frame: { type: "wait" } | Omit<Extract<SessionFrame, { type: "deliver" }>, "id">,
    ) =>
      new Promise<void>((resolve, reject) => {
        if (ended || gates.size >= 16) return reject(new Error("Session callback unavailable"))
        const id = randomUUID()
        gates.add(id)
        callbacks.set(id, (ok) => {
          gates.delete(id)
          callbacks.delete(id)
          if (ok) resolve()
          else reject(new Error("Session callback failed"))
        })
        send({ ...frame, id })
      })
    let child: SessionHandle | undefined
    const execute = async () => {
      if (childId !== undefined && call.method !== "abort") {
        child = owner.resumeConversation
          ? await owner.resumeConversation(childId)
          : children.get(childId)
        if (
          ended ||
          !child ||
          child.conversationId !== childId ||
          child.sessionId !== owner.sessionId
        )
          throw new Error("Unknown session conversation")
      }
      const handle = child ?? owner
      switch (call.method) {
        case "createConversation": {
          if (!owner.createConversation || children.size >= 128)
            throw new Error("Conversation unavailable")
          child = await owner.createConversation(call.checkpoint, call.purpose)
          if (child.conversationId === undefined || child.sessionId !== owner.sessionId)
            throw new Error("Invalid child")
          if (!owner.resumeConversation && !ended) children.set(child.conversationId, child)
          return
        }
        case "prompt": {
          const observe = () => {
            unsubscribe = handle.subscribe(sendEvent)
          }
          // Don't duplicate the preceding prompt's events while the admission
          // gate is still waiting on that prompt's final checkpoint capture.
          if (!call.waitForTurn) observe()
          return handle.prompt(call.text, {
            requestId,
            images: call.images,
            delivery: call.delivery,
            sceneAdmission: call.sceneAdmission,
            projectAdmission: call.projectAdmission,
            onAccepted: () => send({ type: "accepted" }),
            waitForTurn: call.waitForTurn
              ? async () => {
                  await gate({ type: "wait" })
                  if (!ended) observe()
                }
              : undefined,
          })
        }
        case "steerPending":
          if (!handle.steerPending) throw new Error("Pending steer unavailable")
          return handle.steerPending(call.messageId, call.text, call.delivery, {
            requestId,
            images: call.images,
            sceneActor: call.sceneActor,
            projectAdmission: call.projectAdmission,
            onAccepted: () => send({ type: "accepted" }),
            onEvent: sendEvent,
          })
        case "appendPassiveContext": {
          if (!call.observe)
            return handle.appendPassiveContext(call.text, undefined, call.messageId)
          // A passive write returns on enqueue, but its checkpoint can arrive
          // after the current turn. Keep only the observer open until settlement.
          let settle!: () => void
          const settled = new Promise<void>((resolve) => {
            settle = resolve
          })
          await handle.appendPassiveContext(
            call.text,
            (checkpoint) => send({ type: "entry", checkpoint }),
            call.messageId,
            settle,
          )
          send({ type: "queued" })
          return settled
        }
        case "recoverPending":
          return handle.recoverPending((answer, delivery) =>
            gate({ type: "deliver", answer, delivery }),
          )
        case "inspectDurable":
          if (inspection || !handle.inspectDurable)
            throw new AdminError(409, "Inspection unavailable")
          // Cancelling HTTP observation is not proof that the native read has
          // stopped. Keep the storage lease until the operation itself settles.
          read = new AbortController()
          try {
            inspection = handle.inspectDurable(call.query, read.signal)
            return await inspection
          } finally {
            inspection = undefined
          }
        case "hasPendingStatus":
          return handle.hasPendingStatus?.(call.messageId) ?? false
        case "resolvePendingReply":
          return handle.resolvePendingReply?.(call.messageId)
        case "acknowledge":
          return handle.acknowledge(call.requestId, ...call.delivered)
        case "hasPendingResponses":
          return handle.hasPendingResponses()
        case "assertResponseMediaAccess":
          if (!handle.assertResponseMediaAccess) throw new Error("Media unavailable")
          return handle.assertResponseMediaAccess()
        case "readResponseImage": {
          if (!handle.readResponseImage) throw new Error("Media unavailable")
          const image = await handle.readResponseImage(call.requestId, call.id)
          // Avoid a second 40+ MiB JSON string for a full-size generated image.
          const size = 256 * 1024
          for (let start = 0; !ended && start < image.length; start += size)
            send({ type: "image", data: image.toString("base64", start, start + size) })
          return image.length
        }
        case "recordResponseComponent":
          if (!handle.recordResponseComponent) throw new Error("Media unavailable")
          return handle.recordResponseComponent(call.requestId, call.component, call.messageId)
        case "steer":
          return handle.steer(call.text, call.images, requestId)
        case "followUp":
          return handle.followUp(call.text, call.images, requestId)
        case "hasCheckpoint":
          return handle.hasCheckpoint(call.checkpoint)
        case "restoreBranch":
          return handle.restoreBranch(call.checkpoint)
        case "waitForIdle":
          return handle.waitForIdle()
        case "abort":
          return owner.abort()
        case "dispose":
          if (childId !== undefined) children.delete(childId)
          if (inspection) await inspection.catch(() => {})
          return handle.dispose()
        case "refreshState":
          return
      }
    }
    void execute()
      .then((value) => {
        if (!ended) send({ type: "done", state: snapshot(child), value })
      })
      .catch((error: unknown) => {
        send({
          type: "error",
          status: error instanceof AdminError ? error.status : undefined,
          cancelled: error instanceof Error && error.name === "AbortError",
        })
      })
      .finally(() => {
        if (!ended) {
          finish()
          controller.close()
        }
      })
    return new Response(stream, { headers: { "content-type": "application/x-ndjson" } })
  }
  return Object.assign(handle, {
    // Host replacement and storage reset bypass the ordinary dispose RPC.
    async detach() {
      invalidate(true)
      await inspection?.catch(() => {})
    },
  })
}
