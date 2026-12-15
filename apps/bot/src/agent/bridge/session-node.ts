import type { ImageContent } from "@earendil-works/pi-ai"
import type { AgentSessionEventListener } from "@earendil-works/pi-coding-agent"
import type { DurableInspectionQuery, DurableInspectionResponse } from "@narumitw/sumire-contracts"
import { AdminError } from "../../admin/error.js"
import type { ResponseDelivery } from "../durable/state.js"
import type { SessionAnswer, SessionHandle, SteerOptions } from "../session-registry.js"
import {
  deliverySchema,
  maxFrameBytes,
  maxSessionBytes,
  maxSessionMs,
  replacedHeader,
  type SessionCall,
  type SessionFrame,
  type SessionSnapshot,
  type SessionState,
  snapshot,
} from "./session.js"

export type SessionPost = (op: string, data: unknown, signal?: AbortSignal) => Promise<Response>

type Terminal = Extract<SessionFrame, { type: "done" }>
type Hooks = {
  accepted?: () => void
  event?: AgentSessionEventListener
  queued?: () => void
  entry?: (checkpoint: string) => void | Promise<void>
  image?: (chunk: Buffer) => void
  wait?: () => Promise<void>
  deliver?: Parameters<SessionHandle["recoverPending"]>[0]
}

async function readStream(
  response: Response,
  signal: AbortSignal,
  receive?: (frame: SessionFrame) => void | Promise<void>,
): Promise<Terminal> {
  signal.throwIfAborted()
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error(`Session call failed (${response.status})`)
  }
  const reader = response.body.getReader()
  const cancel = () => void reader.cancel().catch(() => {})
  signal.addEventListener("abort", cancel, { once: true })
  let terminal: Terminal | undefined
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let buffer = ""
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxSessionBytes) throw new Error("Session response too large")
      buffer += decoder.decode(value, { stream: true })
      let end = buffer.indexOf("\n")
      while (end !== -1) {
        signal.throwIfAborted()
        if (terminal || Buffer.byteLength(buffer.slice(0, end)) > maxFrameBytes)
          throw new Error("Invalid session frame")
        const frame: SessionFrame = JSON.parse(buffer.slice(0, end))
        buffer = buffer.slice(end + 1)
        if (frame.type === "done") terminal = { ...frame, state: snapshot.parse(frame.state) }
        else if (frame.type === "error") {
          if (frame.cancelled) throw new DOMException("Session call cancelled", "AbortError")
          if (frame.status) throw new AdminError(frame.status, "Durable inspection failed")
          throw new Error("Session operation failed")
        } else {
          if (!receive) throw new Error("Unexpected session event")
          await receive(frame)
        }
        end = buffer.indexOf("\n")
      }
      if (buffer.length > maxFrameBytes) throw new Error("Session frame too large")
    }
    if (!terminal || buffer || decoder.decode()) throw new Error("Truncated session response")
    return terminal
  } finally {
    signal.removeEventListener("abort", cancel)
    cancel()
  }
}

async function open(post: SessionPost, signal: AbortSignal): Promise<SessionSnapshot> {
  return (await readStream(await post("session.open", {}, signal), signal)).state
}

export async function createRemoteSession(post: SessionPost): Promise<SessionHandle> {
  const current = await open(post, AbortSignal.timeout(maxSessionMs))
  return new RemoteSession({ post, current, generation: new AbortController(), busy: 0 })
}

interface Connection {
  post: SessionPost
  current: SessionSnapshot
  generation: AbortController
  busy: number
  aborting?: Promise<void>
  closing?: Promise<void>
}

class RemoteSession implements SessionHandle {
  readonly #listeners = new Set<AgentSessionEventListener>()
  readonly #born: AbortSignal
  #revision = 0
  #childInstance?: string
  #prompting = 0
  #disposed = false

  constructor(
    private readonly link: Connection,
    private child?: SessionState,
  ) {
    this.#born = link.generation.signal
  }

  get sessionId() {
    return this.link.current.sessionId
  }
  get conversationId() {
    return this.state.conversationId
  }
  private get state() {
    return this.child ?? this.link.current.owner
  }
  get isMainStreaming() {
    return this.#prompting > 0 || this.state.main
  }
  get isStreaming() {
    return this.isMainStreaming || this.state.streaming || (!this.child && this.link.busy > 0)
  }
  get isIdle() {
    return !this.isStreaming
  }
  getCheckpoint() {
    return this.state.checkpoint
  }
  recentPassiveContext() {
    return [...this.state.passive]
  }

  async #invoke(call: SessionCall, hooks: Hooks = {}, external?: AbortSignal): Promise<Terminal> {
    const { link } = this
    if (this.child) this.#born.throwIfAborted()
    if (this.#disposed || link.closing) throw new DOMException("Session closed", "AbortError")
    const failure = new AbortController()
    const signal = AbortSignal.any([
      link.generation.signal,
      failure.signal,
      AbortSignal.timeout(maxSessionMs),
      ...(external ? [external] : []),
    ])
    if (link.aborting) await link.aborting
    signal.throwIfAborted()
    const send = (s: SessionSnapshot) => {
      const data = {
        instance: s.instance,
        epoch: s.epoch,
        sessionId: s.sessionId,
        conversationId: s.owner.conversationId,
        childId: this.child?.conversationId,
        call,
      }
      if (Buffer.byteLength(JSON.stringify(data)) > maxSessionBytes)
        throw new Error("Session request too large")
      return link.post("session.call", data, signal)
    }
    let current = link.current
    let response = await send(current)
    if (response.status === 412 && response.headers.get(replacedHeader) === "1") {
      await response.body?.cancel()
      signal.throwIfAborted()
      const next = await open(link.post, signal)
      signal.throwIfAborted()
      if (
        next.sessionId !== current.sessionId ||
        next.owner.conversationId !== current.owner.conversationId ||
        next.instance === current.instance
      )
        throw new Error("Session identity changed")
      if (link.current.instance === current.instance) link.current = next
      if (link.current.instance !== next.instance)
        throw new Error("Session changed during reconnect")
      current = link.current
      response = await send(current)
    }
    const gates = new Set<string>()
    let callbackError: unknown
    const respond = async (id: string, task: () => Promise<void>) => {
      if (typeof id !== "string" || gates.has(id) || gates.size >= 10_000)
        throw new Error("Invalid session callback")
      gates.add(id)
      let ok = true
      try {
        await task()
      } catch (error) {
        callbackError ??= error
        ok = false
      }
      signal.throwIfAborted()
      const reply = await link.post(
        "session.callback",
        { instance: current.instance, id, ok },
        signal,
      )
      await reply.body?.cancel()
      if (!reply.ok) throw new Error("Session callback was rejected")
    }
    const result = await readStream(response, signal, (frame) => {
      if (link.current.instance !== current.instance) throw new Error("Stale session event")
      switch (frame.type) {
        case "accepted":
          hooks.accepted?.()
          return
        case "event":
          hooks.event?.(frame.event)
          return
        case "queued":
          hooks.queued?.()
          return
        case "entry":
          return hooks.entry?.(frame.checkpoint)
        case "image":
          if (!hooks.image || typeof frame.data !== "string") throw new Error("Unexpected image")
          hooks.image(Buffer.from(frame.data, "base64"))
          return
        case "wait":
          if (!hooks.wait || gates.size) throw new Error("Unexpected turn gate")
          void respond(frame.id, hooks.wait).catch((error) => failure.abort(error))
          return
        case "deliver": {
          const deliver = hooks.deliver
          if (
            !deliver ||
            typeof frame.answer?.text !== "string" ||
            !deliverySchema.safeParse(frame.delivery).success
          )
            throw new Error("Unexpected delivery")
          // Independent outbox deliveries can overlap. The terminal frame is
          // not sent until every callback (including nested acknowledgements) returns.
          void respond(frame.id, () => deliver(frame.answer, frame.delivery)).catch((error) =>
            failure.abort(error),
          )
          return
        }
        default:
          throw new Error("Unknown session event")
      }
    }).catch((error) => {
      failure.abort(error)
      throw callbackError ?? error
    })
    signal.throwIfAborted()
    const { state } = result
    if (
      link.current.instance !== current.instance ||
      state.instance !== current.instance ||
      state.sessionId !== current.sessionId
    )
      throw new Error("Stale session response")
    if (state.revision > link.current.revision) link.current = state
    if (
      this.child &&
      (state.revision > this.#revision || current.instance !== this.#childInstance)
    ) {
      this.#childInstance = current.instance
      if (!state.child || state.child.conversationId !== this.child.conversationId)
        throw new Error("Mismatched session conversation")
      this.child = state.child
      this.#revision = state.revision
    }
    return result
  }

  async #call<T>(call: SessionCall, hooks?: Hooks, signal?: AbortSignal): Promise<T> {
    const busy =
      call.method === "prompt" || call.method === "steerPending" || call.method === "recoverPending"
    if (busy) this.link.busy++
    if (call.method === "prompt") this.#prompting++
    try {
      return (await this.#invoke(call, hooks, signal)).value as T
    } finally {
      if (busy) this.link.busy--
      if (call.method === "prompt") this.#prompting--
    }
  }

  subscribe(listener: AgentSessionEventListener) {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  prompt(text: string, options: Parameters<SessionHandle["prompt"]>[1] = {}) {
    // Bind progress to this submission; delayed frames must not reach a later
    // subscriber on the same conversation or a sibling fork.
    const listeners = [...this.#listeners]
    return this.#call<SessionAnswer>(
      {
        method: "prompt",
        text,
        images: options.images,
        delivery: options.delivery,
        sceneAdmission: options.sceneAdmission,
        projectAdmission: options.projectAdmission,
        waitForTurn: !!options.waitForTurn,
      },
      {
        wait: options.waitForTurn,
        accepted: options.onAccepted,
        event: (event) => {
          for (const listener of listeners) {
            if (!this.#listeners.has(listener)) continue
            try {
              listener(event)
            } catch {
              /* A listener cannot interrupt a turn. */
            }
          }
        },
      },
    )
  }

  steerPending(messageId: number, text: string, delivery: ResponseDelivery, options: SteerOptions) {
    return this.#call<SessionAnswer | undefined>(
      {
        method: "steerPending",
        messageId,
        text,
        delivery,
        images: options.images,
        sceneActor: options.sceneActor,
        projectAdmission: options.projectAdmission,
      },
      { accepted: options.onAccepted, event: options.onEvent },
    )
  }

  appendPassiveContext(
    text: string,
    onEntry?: Hooks["entry"],
    messageId?: number,
    onSettled?: () => void,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      void this.#call<void>(
        { method: "appendPassiveContext", text, messageId, observe: !!(onEntry || onSettled) },
        { entry: onEntry, queued: resolve },
      )
        .then(resolve, reject)
        .finally(onSettled)
    })
  }

  async createConversation(checkpoint?: string, purpose?: "article" | "reply") {
    const { state } = await this.#invoke({ method: "createConversation", checkpoint, purpose })
    if (!state.child?.conversationId) throw new Error("Missing conversation")
    return new RemoteSession(this.link, state.child)
  }

  refreshState() {
    return this.#call<void>({ method: "refreshState" })
  }
  resolvePendingReply(messageId: number) {
    return this.#call<string | undefined>({ method: "resolvePendingReply", messageId })
  }
  hasPendingStatus(messageId: number) {
    return this.#call<boolean>({ method: "hasPendingStatus", messageId })
  }
  hasCheckpoint(checkpoint: string) {
    return this.#call<boolean>({ method: "hasCheckpoint", checkpoint })
  }
  restoreBranch(checkpoint: string) {
    return this.#call<void>({ method: "restoreBranch", checkpoint })
  }
  steer(text: string, images?: ImageContent[]) {
    return this.#call<"queued">({ method: "steer", text, images })
  }
  followUp(text: string, images?: ImageContent[]) {
    return this.#call<"queued">({ method: "followUp", text, images })
  }
  waitForIdle() {
    return this.#call<void>({ method: "waitForIdle" })
  }
  inspectDurable(query: DurableInspectionQuery, signal: AbortSignal) {
    return this.#call<DurableInspectionResponse>({ method: "inspectDurable", query }, {}, signal)
  }
  acknowledge(requestId: string, ...delivered: number[]) {
    return this.#call<void>({ method: "acknowledge", requestId, delivered })
  }
  hasPendingResponses() {
    return this.#call<boolean>({ method: "hasPendingResponses" })
  }
  assertResponseMediaAccess() {
    return this.#call<void>({ method: "assertResponseMediaAccess" })
  }
  async readResponseImage(requestId: string, id: string) {
    const chunks: Buffer[] = []
    const size = await this.#call<number>(
      { method: "readResponseImage", requestId, id },
      { image: (chunk) => chunks.push(chunk) },
    )
    const image = Buffer.concat(chunks)
    if (!size || image.length !== size) throw new Error("Incomplete image")
    return image
  }
  recordResponseComponent(requestId: string, component: string, messageId: number) {
    return this.#call<void>({ method: "recordResponseComponent", requestId, component, messageId })
  }
  recoverPending(deliver: Parameters<SessionHandle["recoverPending"]>[0]) {
    return this.#call<void>({ method: "recoverPending" }, { deliver })
  }

  abort(): Promise<void> {
    const { link } = this
    if (link.closing) return link.closing
    if (this.#disposed || (this.child && this.#born.aborted))
      return Promise.reject(new DOMException("Session closed", "AbortError"))
    if (link.aborting) return link.aborting
    if (this.child) return new RemoteSession(link).abort()
    link.generation.abort()
    link.generation = new AbortController()
    link.aborting = this.#call<void>({ method: "abort" }).finally(() => {
      link.aborting = undefined
    })
    return link.aborting
  }

  dispose(): Promise<void> {
    const { link } = this
    if (link.closing) return link.closing
    if (this.#disposed || (this.child && this.#born.aborted)) return Promise.resolve()
    if (link.aborting) return link.aborting.then(() => this.dispose())
    this.#listeners.clear()
    if (!this.child) {
      link.generation.abort()
      link.generation = new AbortController()
    }
    const closing = this.#call<void>({ method: "dispose" })
    this.#disposed = true
    if (!this.child) link.closing = closing
    return closing
  }
}
