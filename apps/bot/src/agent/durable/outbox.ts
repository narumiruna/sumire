import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import {
  AssistantEntry,
  type ConversationId,
  type EntryId,
  type EntryRecord,
  type Harness,
  LiveDoc,
  type SubmissionRecord,
  type UserInput,
} from "@earendil-works/pi-durable"
import type { ProjectPreviewReceipt } from "../../three-projects/types.js"
import { assistantText, checkpointId } from "./entries.js"
import type { GeneratedMedia, GeneratedMediaFiles } from "./media.js"
import {
  canAdmitSavedInput,
  canvasBindingKey,
  captureAnswerBindings,
  captureInterruptedBindings,
  OutboxDoc,
  type PendingResponse,
  ProjectBindingDoc,
  projectBindingKey,
  type ResponseDelivery,
  SceneBindingDoc,
  sceneStatusKey,
} from "./state.js"

export type DurableAnswer = {
  text: string
  entryId?: string
  inputEntryId?: string
  requestId?: string
  media?: GeneratedMedia[]
  projectPreview?: ProjectPreviewReceipt
  projectTopicId?: number
  textMessageIds?: number[]
}
export const NO_RESPONSE_TEXT = "模型沒有回覆內容，請稍後再試。"
export const MAX_CONCURRENT_DELIVERIES = 4

/** Persist response components. Only the transport can acknowledge complete delivery. */
export class DurableOutbox {
  readonly #admissions = new Map<string, Promise<void>>()

  constructor(
    private readonly harness: Harness,
    private readonly files?: GeneratedMediaFiles,
    private readonly beforeSubmit?: (pending: PendingResponse) => Promise<() => void>,
    private readonly admitCanvas?: (pending: PendingResponse) => void,
  ) {}

  async record(pending: PendingResponse): Promise<void> {
    // A snapshot checks the binding without creating an empty document for every reply.
    const project = pending.projectAdmission
    if (project && !project.projectId && project.replyToBotMessageId !== undefined) {
      const bindingFor = (reference: string | number) =>
        this.harness.snapshot(ProjectBindingDoc, projectBindingKey(project, reference), context)
      for (const reference of [project.checkpoint, project.replyToBotMessageId]) {
        if (reference === undefined) continue
        if (project.liveCanvas) {
          const shared = await this.harness.snapshot(
            ProjectBindingDoc,
            canvasBindingKey(project, reference),
            context,
          )
          if (shared?.canvasId) {
            pending.replyCanvasId = shared.canvasId
            if (shared.projectId) project.projectId = shared.projectId
            break
          }
        }
        let binding = await bindingFor(reference)
        if (!binding) continue
        const retry = binding.retryReference
        if (retry !== undefined) binding = await bindingFor(retry)
        if (binding?.canvasId) pending.replyCanvasId = binding.canvasId
        if (binding?.projectId) project.projectId = binding.projectId
        else if (retry !== undefined && binding?.retryReference === retry)
          pending.projectRetryReference = retry
        break
      }
    }
    const admission = pending.sceneAdmission
    if (admission?.selection.kind === "reply") {
      const { checkpoint, messageId } = admission.selection
      const scene =
        checkpoint && (await this.harness.snapshot(SceneBindingDoc, checkpoint, context))?.sceneId
      if (checkpoint && scene) {
        admission.selection = { kind: "reply", checkpoint }
        // Older live answers predate topic-wide project bindings but kept an exact scene ID.
        if (project?.liveCanvas && project.checkpoint === checkpoint && !project.projectId)
          pending.replyCanvasId ??= scene
      } else if (
        messageId !== undefined &&
        (
          await this.harness.snapshot(
            SceneBindingDoc,
            sceneStatusKey(admission, messageId),
            context,
          )
        )?.sceneId
      )
        admission.selection = { kind: "reply", messageId }
      else admission.selection = { kind: "none" }
    }
    this.admitCanvas?.(pending)
    await this.harness.commit(async (tx) => {
      ;(await tx.doc(OutboxDoc)).pending.push(pending)
    }, context)
  }

  private async waitForPlacement(target: PendingResponse, isStale: () => boolean) {
    // Install the observer before reading the submission so placement cannot race the wait.
    let placed!: () => void
    const ready = new Promise<void>((resolve) => {
      placed = resolve
    })
    const observation = this.harness.observeCommits({
      advance: ({ changes }) => {
        if (
          changes.some(
            (change) =>
              change.type === "submission" &&
              change.value.conversationId === target.conversationId &&
              change.value.requestId === target.requestId &&
              change.value.status !== "queued",
          )
        )
          placed()
      },
      end: placed,
    })
    try {
      const record = await this.harness.commit(
        (tx) => tx.submissionByRequest(target.conversationId, target.requestId),
        context,
      )
      if (record?.status === "queued") {
        this.harness.resume()
        await ready
      } else if (!record && canAdmitSavedInput(target) && !isStale()) {
        await this.admitPending(target, isStale)
      }
    } finally {
      observation.detach()
    }
  }

  async admitSteer(target: PendingResponse, pending: PendingResponse, isStale: () => boolean) {
    await this.waitForPlacement(target, isStale)
    if (isStale()) return undefined
    const conversation = await this.harness.conversation(target.conversationId, context)
    if (!conversation) return undefined
    // The running conversation already holds an admission permit. Check its exact input and
    // commit the steer and its delivery together, before a different run can take its place.
    return this.harness.commit(async (tx) => {
      const outbox = await tx.doc(OutboxDoc)
      if (!outbox.pending.some((item) => item.requestId === target.requestId)) return
      const original = await tx.submissionByRequest(conversation.id, target.requestId)
      const live = await tx.doc(LiveDoc, conversation.id)
      if (original?.status !== "placed" || !live.run?.inputs.includes(original.id)) return
      // Consecutive corrections may share a later answer even after the original run ends.
      let predecessor = original.id
      for (const item of outbox.pending) {
        if (item.conversationId !== conversation.id || item.steerAfter === undefined) continue
        const prior = await tx.submissionByRequest(conversation.id, item.requestId)
        if (prior && (prior.status === "queued" || prior.status === "placed"))
          predecessor = prior.id
      }
      if (isStale()) return
      const id = await conversation.admit(tx, {
        type: "input",
        requestId: pending.requestId,
        content: pending.content as UserInput,
        whenBusy: "steer",
        whenIdle: "reject",
      })
      outbox.pending.push({ ...pending, steerAfter: predecessor })
      return id
    }, context)
  }

  async relateInput(conversationId: ConversationId, requestId: string): Promise<void> {
    await this.harness.commit(async (tx) => {
      const live = await tx.doc(LiveDoc, conversationId)
      for (const item of (await tx.doc(OutboxDoc)).pending) {
        if (item.conversationId !== conversationId) continue
        for (const id of [item.requestId, ...(item.relatedRequestIds ?? [])]) {
          const input = await tx.submissionByRequest(conversationId, id)
          if (input && live.run?.inputs.includes(input.id)) {
            item.relatedRequestIds = [...(item.relatedRequestIds ?? []), requestId]
            return
          }
        }
      }
    }, context)
  }
  async clear(): Promise<string[]> {
    const { media, canvases } = await this.harness.commit(async (tx) => {
      const outbox = await tx.doc(OutboxDoc)
      const media = outbox.pending.flatMap((item) => item.media ?? []).map((item) => ({ ...item }))
      for (const item of outbox.pending) await captureInterruptedBindings(tx, item)
      const canvases = outbox.pending
        .filter((item) => item.canvasId || item.openingCanvas)
        .map((item) => item.requestId)
      outbox.pending = []
      return { media, canvases }
    }, context)
    await Promise.all(media.map((item) => this.files?.remove(item)))
    return canvases
  }
  async acknowledge(requestId: string, delivered: readonly number[] = []): Promise<void> {
    const media = await this.harness.commit(async (tx) => {
      const outbox = await tx.doc(OutboxDoc)
      const pending = outbox.pending.find((item) => item.requestId === requestId)
      if (pending) await captureInterruptedBindings(tx, pending, delivered)
      const media = pending?.media ?? []
      if (media.some((item) => item.messageId === undefined))
        throw new Error("Image delivery is incomplete")
      outbox.mediaReceipts ??= []
      for (const item of media)
        outbox.mediaReceipts.push({ requestId, id: item.id, messageId: item.messageId as number })
      outbox.mediaReceipts = outbox.mediaReceipts.slice(-100)
      outbox.pending = outbox.pending.filter((item) => item.requestId !== requestId)
      return media.map((item) => ({ ...item }))
    }, context)
    await Promise.all(media.map((item) => this.files?.remove(item)))
  }
  async hasPendingResponses(): Promise<boolean> {
    return Boolean((await this.harness.snapshot(OutboxDoc, context))?.pending.length)
  }
  async prepareFiles(): Promise<void> {
    const outbox = await this.harness.snapshot(OutboxDoc, context)
    await this.files?.prune(outbox?.pending.flatMap((item) => item.media ?? []) ?? [])
  }
  async answer(requestId: string, text: string, entry?: EntryRecord): Promise<DurableAnswer> {
    const pending = (await this.harness.snapshot(OutboxDoc, context))?.pending.find(
      (item) => item.requestId === requestId,
    )
    const predecessor = pending?.steerAfter
    if (entry && predecessor !== undefined) {
      const previous = await this.harness.commit((tx) => tx.submission(predecessor), context)
      if (
        previous?.type === "input" &&
        previous.status === "done" &&
        previous.conversationId === entry.conversationId &&
        previous.answer === entry.id
      )
        text = "補充內容已併入同一則回覆。"
    }
    return {
      text,
      requestId,
      ...(entry ? { entryId: checkpointId(entry) } : {}),
      ...(entry && pending?.projectPreview ? { projectPreview: pending.projectPreview } : {}),
      ...((pending?.projectBuildFailed ||
        pending?.projectCheckpoint ||
        pending?.canvasId ||
        pending?.replyCanvasId) &&
      pending.projectAdmission?.topicId !== undefined
        ? { projectTopicId: pending.projectAdmission.topicId }
        : {}),
      ...(pending?.media?.length
        ? { media: pending.media, textMessageIds: pending.textMessageIds ?? [] }
        : {}),
    }
  }
  async readImage(
    requestId: string,
    id: string,
    authorize: (media: GeneratedMedia) => Promise<void>,
  ): Promise<Buffer> {
    const pending = (await this.harness.snapshot(OutboxDoc, context))?.pending.find(
      (item) => item.requestId === requestId,
    )
    const media = pending?.media?.find((item) => item.id === id)
    if (!media || !this.files) throw new Error("Image delivery is unavailable")
    await authorize(media)
    const bytes = await this.files.read(media)
    await authorize(media)
    return bytes
  }
  async recordComponent(requestId: string, component: string, messageId: number): Promise<void> {
    if (!Number.isSafeInteger(messageId) || messageId <= 0)
      throw new Error("Invalid Telegram message ID")
    await this.harness.commit(async (tx) => {
      const pending = (await tx.doc(OutboxDoc)).pending.find((item) => item.requestId === requestId)
      if (!pending) throw new Error("Image delivery was cancelled")
      if (component === "text") pending.textMessageIds = [messageId]
      else {
        const media = pending.media?.find((item) => item.id === component)
        if (!media) throw new Error("Image delivery is unavailable")
        media.messageId = messageId
      }
    }, context)
  }
  async waitForRelated(requestId: string): Promise<void> {
    const pending = (await this.harness.snapshot(OutboxDoc, context))?.pending.find(
      (item) => item.requestId === requestId,
    )
    if (pending && (await this.relatedBusy(pending)))
      await (await this.harness.conversation(pending.conversationId, context))?.waitForIdle(context)
  }

  private async relatedBusy(pending: PendingResponse): Promise<boolean> {
    if (!pending.relatedRequestIds?.length) return false
    const unfinished = await this.harness.commit(async (tx) => {
      for (const id of pending.relatedRequestIds ?? []) {
        const input = await tx.submissionByRequest(pending.conversationId, id)
        if (input && input.status !== "done" && input.status !== "unanswered") return true
      }
      return false
    }, context)
    return (
      unfinished &&
      Boolean((await this.harness.snapshot(LiveDoc, pending.conversationId, context))?.run)
    )
  }

  async admitPendingConversation(
    conversationId: ConversationId,
    isClosing: () => boolean,
  ): Promise<boolean> {
    const pending =
      (await this.harness.snapshot(OutboxDoc, context))?.pending.filter(
        (item) => item.conversationId === conversationId,
      ) ?? []
    await Promise.all(
      pending.map(async (item) => {
        if (isClosing() || !canAdmitSavedInput(item)) return
        const native = await this.harness.commit(
          (tx) => tx.submissionByRequest(item.conversationId, item.requestId),
          context,
        )
        if (!native && !isClosing()) await this.admitPending(item, isClosing)
      }),
    )
    return pending.length > 0
  }

  async recoverPending(
    deliver: (answer: DurableAnswer, delivery: ResponseDelivery) => Promise<void>,
    isClosing: () => boolean,
  ): Promise<void> {
    if (isClosing()) return
    const remaining = new Set(
      (await this.harness.snapshot(OutboxDoc, context))?.pending.map((item) => item.requestId),
    )
    const active = new Set<Promise<void>>()
    const admissions = new Map<string, Promise<void>>()
    const errors: unknown[] = []
    let revision = 0
    let wake: (() => void) | undefined
    let ended = false
    const notify = () => {
      revision++
      wake?.()
      wake = undefined
    }
    // One subscription serves every request. Running submissions do not occupy delivery slots.
    const observation = this.harness.observeCommits({
      advance: (publication) => {
        if (
          publication.changes.some(
            (change) =>
              change.type === "submission" ||
              (change.type === "document" && change.record.kind === OutboxDoc.definition.kind),
          )
        )
          notify()
      },
      end: (end) => {
        ended = true
        if (end.kind === "failed" && !isClosing()) errors.push(end.error)
        notify()
      },
    })
    try {
      this.harness.resume()
      while (remaining.size && !isClosing() && !ended) {
        const before = revision
        const current = (await this.harness.snapshot(OutboxDoc, context))?.pending ?? []
        const present = new Set(current.map((item) => item.requestId))
        for (const id of remaining) if (!present.has(id)) remaining.delete(id)
        for (const pending of current) {
          if (isClosing() || ended || active.size >= MAX_CONCURRENT_DELIVERIES) break
          if (!remaining.has(pending.requestId)) continue
          try {
            const conversation = await this.harness.conversation(pending.conversationId, context)
            if (!conversation) throw new Error("Durable outbox conversation is missing")
            if (this.beforeSubmit && canAdmitSavedInput(pending)) {
              const saved = await this.harness.commit(
                (tx) => tx.submissionByRequest(pending.conversationId, pending.requestId),
                context,
              )
              if (!saved) {
                if (!admissions.has(pending.requestId)) {
                  admissions.set(
                    pending.requestId,
                    this.admitPending(pending, isClosing)
                      .catch((error: unknown) => {
                        errors.push(error)
                        remaining.delete(pending.requestId)
                      })
                      .finally(notify),
                  )
                }
                continue
              }
            }
            const id = await this.harness.commit(async (tx) => {
              // Cancellation and admission share the same commit, including unsent delivery intents.
              const current = (await tx.doc(OutboxDoc)).pending.find(
                (item) => item.requestId === pending.requestId,
              )
              if (isClosing() || !current) return undefined
              const saved = await tx.submissionByRequest(pending.conversationId, pending.requestId)
              if (saved) return saved.id
              // A saved answer without its native submission cannot authorize model replay.
              if (!canAdmitSavedInput(current)) return null
              return conversation.admit(tx, {
                type: "input",
                requestId: pending.requestId,
                content: pending.content as UserInput,
              })
            }, context)
            if (id === undefined) {
              remaining.delete(pending.requestId)
              continue
            }
            const submission = id === null ? undefined : await this.harness.submission(id, context)
            if (id !== null && !submission) throw new Error("Durable outbox submission is missing")
            const settled = await submission?.status(context)
            if (settled && settled.status !== "done" && settled.status !== "unanswered") continue
            if (await this.relatedBusy(pending)) continue
            remaining.delete(pending.requestId)
            const task = this.recoverAnswer(pending, settled, deliver, isClosing)
              .catch((error: unknown) => {
                errors.push(error)
              })
              .finally(() => {
                active.delete(task)
                notify()
              })
            active.add(task)
          } catch (error) {
            remaining.delete(pending.requestId)
            errors.push(error)
          }
        }
        if (remaining.size && !isClosing() && !ended && revision === before)
          await new Promise<void>((resolve) => {
            wake = resolve
          })
      }
    } catch (error) {
      errors.push(error)
    } finally {
      // A failed delivery must not release the Harness owner while peer deliveries still run.
      await Promise.allSettled([...active, ...admissions.values()])
      observation.detach()
    }
    if (errors.length) throw new AggregateError(errors, "Durable outbox recovery failed")
  }
  private admitPending(pending: PendingResponse, isClosing: () => boolean): Promise<void> {
    const existing = this.#admissions.get(pending.requestId)
    if (existing) return existing
    const admission = this.admit(pending, isClosing).finally(() => {
      this.#admissions.delete(pending.requestId)
    })
    this.#admissions.set(pending.requestId, admission)
    return admission
  }

  private async admit(pending: PendingResponse, isClosing: () => boolean): Promise<void> {
    const release = await this.beforeSubmit?.(pending)
    let admitted = false
    try {
      if (isClosing()) return
      const conversation = await this.harness.conversation(pending.conversationId, context)
      if (!conversation) throw new Error("Durable outbox conversation is missing")
      if (pending.waitForTurn) await conversation.waitForIdle(context)
      const id = await this.harness.commit(async (tx) => {
        const current = (await tx.doc(OutboxDoc)).pending.find(
          (item) => item.requestId === pending.requestId,
        )
        if (!current || isClosing()) return undefined
        const saved = await tx.submissionByRequest(pending.conversationId, pending.requestId)
        if (saved) return saved.id
        if (!canAdmitSavedInput(current)) return undefined
        return conversation.admit(tx, {
          type: "input",
          requestId: pending.requestId,
          content: current.content as UserInput,
        })
      }, context)
      if (id !== undefined) {
        admitted = true
        void conversation.waitForIdle(context).then(release, release)
      }
    } finally {
      if (!admitted) release?.()
    }
  }

  private async recoverAnswer(
    pending: PendingResponse,
    settled: SubmissionRecord | undefined,
    deliver: (answer: DurableAnswer, delivery: ResponseDelivery) => Promise<void>,
    isClosing: () => boolean,
  ): Promise<void> {
    const entry = await this.harness.commit(async (tx) => {
      const current = (await tx.doc(OutboxDoc)).pending.find(
        (item) => item.requestId === pending.requestId,
      )
      if (!current || isClosing()) return undefined
      const native =
        settled?.type === "input" && settled.status === "done"
          ? await tx.entry(AssistantEntry, settled.answer)
          : undefined
      const entry = native?.conversationId === pending.conversationId ? native : undefined
      // The native terminal submission is authoritative, including for old, incorrect caches.
      if (entry) {
        await captureAnswerBindings(tx, current, entry.id)
        current.answerEntryId = entry.id
      } else if (settled) delete current.answerEntryId
      // If the native submission is missing, retain the invalid cache only to prevent replay.
      // It is never used as an answer or a reply checkpoint.
      return entry
    }, context)
    const text = assistantText(entry)
    const answer = await this.answer(pending.requestId, text, entry)
    if (settled?.type === "input" && settled.entry !== undefined) {
      const input = await this.harness.commit((tx) => tx.entry(settled.entry as EntryId), context)
      if (input?.conversationId === pending.conversationId)
        answer.inputEntryId = checkpointId(input)
    }
    if (!answer.text && !answer.media?.length)
      answer.text =
        answer.projectPreview && "published" in answer.projectPreview
          ? "作品已發布到原畫布。"
          : entry
            ? NO_RESPONSE_TEXT
            : "AI 服務暫時無法使用，請稍後再試。"
    const current = (await this.harness.snapshot(OutboxDoc, context))?.pending.find(
      (item) => item.requestId === pending.requestId,
    )
    if (!current || isClosing()) return
    await deliver(answer, text ? current.delivery : { ...current.delivery, mode: "default" })
  }
  async captureAnswer(requestId: string, entryId: EntryId): Promise<void> {
    await this.harness.commit(async (tx) => {
      const pending = (await tx.doc(OutboxDoc)).pending.find((item) => item.requestId === requestId)
      if (pending) {
        await captureAnswerBindings(tx, pending, entryId)
        pending.answerEntryId = entryId
      }
    }, context)
  }
}
