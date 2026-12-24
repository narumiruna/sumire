import { type Bot, Context } from "grammy"

import { checkpointAttributes } from "../agent/durable/entries.js"
import type { ChatSessionRegistry } from "../agent/session-registry.js"
import {
  errorAttributes,
  isCancellation,
  type Logger,
  setSpanError,
  withLogSpan,
} from "../logging.js"
import type { SceneStore } from "../scenes/store.js"
import type { ThreeProjectStore } from "../three-projects/store.js"
import type { ProjectOwner } from "../three-projects/types.js"
import type { createTelegramDelivery } from "./delivery.js"
import { deliverGeneratedResponse, type MediaDeliverySessions } from "./media-delivery.js"
import { canvasBuildReply, deliverThreeProjectPreview } from "./three-projects.js"

export async function recoverTelegramResponses(
  bot: Bot,
  sessions: Pick<ChatSessionRegistry, "recover" | "recordDelivery"> & MediaDeliverySessions,
  delivery: ReturnType<typeof createTelegramDelivery>,
  chatIds: readonly number[],
  logger?: Logger,
  projects?: {
    store: ThreeProjectStore
    authorize: (owner: ProjectOwner) => void
    scenes?: SceneStore
  },
): Promise<void> {
  await withLogSpan(
    logger,
    "telegram.recovery",
    {
      "recovery.chat_count": chatIds.length,
      "recovery.phase": "schedule",
    },
    async (root) => {
      try {
        await sessions.recover(chatIds, async (chatId, answer, saved, checkpoint, isCurrent) =>
          withLogSpan(
            logger,
            "telegram.recover_response",
            {
              "telegram.chat_id": chatId,
              "telegram.message_id": saved.sourceMessageId,
              ...(checkpoint ? checkpointAttributes(checkpoint) : {}),
              ...((checkpoint?.requestId ?? answer.requestId) === undefined
                ? {}
                : { "pi.request_id": (checkpoint?.requestId ?? answer.requestId) as string }),
            },
            async (span) => {
              let stage = answer.media?.length ? "media" : "text"
              const finish = (delivered: boolean, cancelled = false) => {
                const outcome = delivered
                  ? "delivered"
                  : cancelled || !isCurrent()
                    ? "cancelled"
                    : "incomplete"
                if (outcome === "incomplete")
                  setSpanError(span, { name: "RecoveryIncompleteError" })
                span.setAttribute("operation.outcome", outcome)
                span.setAttribute("recovery.outcome", outcome)
                if (!delivered) span.setAttribute("delivery.stage", stage)
                return delivered
              }
              try {
                const topicId = answer.projectPreview?.topicId ?? answer.projectRetryTopicId
                const recoveryContext = new Context(
                  {
                    update_id: 0,
                    message: {
                      message_id: saved.sourceMessageId,
                      date: 0,
                      from: {
                        id: answer.projectPreview?.userId ?? 0,
                        is_bot: false,
                        first_name: "Recovered sender",
                      },
                      chat:
                        chatId < 0
                          ? { id: chatId, type: "supergroup", title: "Recovered group" }
                          : { id: chatId, type: "private", first_name: "Recovered chat" },
                      ...(topicId !== undefined
                        ? { is_topic_message: true, message_thread_id: topicId }
                        : {}),
                    },
                  },
                  bot.api,
                  bot.botInfo,
                )
                let previewMessageId: number | undefined
                if (answer.projectPreview) {
                  if ("published" in answer.projectPreview) {
                    answer.text = canvasBuildReply(
                      recoveryContext,
                      answer.projectPreview,
                      answer.text,
                      projects?.store,
                      projects?.scenes,
                    )
                  } else if (projects) {
                    stage = "project_preview"
                    if (!checkpoint) return finish(false)
                    previewMessageId = await deliverThreeProjectPreview(
                      recoveryContext,
                      projects.store,
                      { userId: answer.projectPreview.userId, chatId, topicId },
                      answer.projectPreview.id,
                      saved.sourceMessageId,
                      isCurrent,
                      projects.authorize,
                      logger,
                      "recovery",
                    )
                    if (previewMessageId === undefined)
                      answer.text = "Three.js 預覽已失效，請重新建置。"
                    stage = answer.media?.length ? "media" : "text"
                  }
                }
                if (answer.media?.length) {
                  if (!checkpoint) return finish(false)
                  if (previewMessageId !== undefined)
                    await sessions.recordDelivery(chatId, checkpoint, [previewMessageId], false)
                  const result = await deliverGeneratedResponse(
                    recoveryContext,
                    sessions,
                    delivery,
                    answer,
                    checkpoint,
                    saved,
                    isCurrent,
                    logger,
                  )
                  return finish(result === "delivered", result === "stale")
                }
                const options = {
                  reply_parameters: {
                    message_id: saved.sourceMessageId,
                    allow_sending_without_reply: true,
                  },
                }
                const delivered =
                  saved.statusMessageId === undefined
                    ? await delivery.guardedReply(
                        recoveryContext,
                        answer.text,
                        options,
                        isCurrent,
                        saved.mode,
                      )
                    : await delivery.editOrReply(
                        recoveryContext,
                        chatId,
                        saved.statusMessageId,
                        answer.text,
                        options,
                        isCurrent,
                        saved.mode,
                      )
                if (delivered.result !== "delivered" || !isCurrent()) {
                  return finish(false, delivered.result === "stale")
                }
                const messageId = delivered.message?.message_id ?? saved.statusMessageId
                if (messageId === undefined) return finish(false)
                span.setAttribute("delivery.message_id", messageId)
                stage = "ack"
                // An unanswered notice has no transcript checkpoint. Keep the actual
                // Telegram ID for the registry's final acknowledgement.
                if (!checkpoint) answer.textMessageIds = [messageId]
                await sessions.recordDelivery(
                  chatId,
                  checkpoint,
                  previewMessageId === undefined ? [messageId] : [messageId, previewMessageId],
                )
                return finish(true)
              } catch (error) {
                const metadata = errorAttributes(error)
                const cancelled = !isCurrent() || isCancellation(error)
                if (cancelled) {
                  for (const [key, value] of Object.entries(metadata)) span.setAttribute(key, value)
                  span.setAttribute("operation.outcome", "cancelled")
                  span.setAttribute("recovery.outcome", "cancelled")
                } else {
                  setSpanError(span, error)
                  span.setAttribute("recovery.outcome", "error")
                }
                span.setAttribute("delivery.stage", stage)
                throw error
              }
            },
          ),
        )
        // Registry recovery schedules background work; do not await it or repeat delivery here.
        root.setAttribute("operation.outcome", "scheduled")
        root.setAttribute("recovery.outcome", "scheduled")
      } catch (error) {
        setSpanError(root, error)
        root.setAttribute("recovery.outcome", "error")
        throw error
      }
    },
  )
}
