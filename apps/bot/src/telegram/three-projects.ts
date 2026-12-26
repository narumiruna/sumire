import { threeSceneUrl } from "@narumitw/sumire-contracts/three-scenes"
import { decodeImage } from "@narumitw/sumire-imagegen"
import { threeProjectLimits } from "@narumitw/sumire-three-projects/types"
import { type Bot, type Context, GrammyError, InputFile } from "grammy"
import type { Message, User } from "grammy/types"
import {
  isCancellation,
  type Logger,
  type SpanAttributes,
  setSpanError,
  withLogSpan,
} from "../logging.js"
import type { SceneStore } from "../scenes/store.js"
import { ApprovalError, type ThreeProjectStore } from "../three-projects/store.js"
import {
  type ProjectAdmission,
  type ProjectOwner,
  type ProjectPreviewReceipt,
  validProjectOwner,
} from "../three-projects/types.js"
import { telegramImageMethod } from "./media-delivery.js"
import { repliedBotMessageId } from "./messages.js"

type PreviewStore = Pick<ThreeProjectStore, "preview" | "bindPreview">
type CallbackStore = Pick<ThreeProjectStore, "confirm" | "bindPublication" | "withdraw">
type Action = "confirm" | "withdraw"
const callbackPattern = /^three:(confirm|withdraw):([A-Za-z0-9_-]+)$/u
const noLinkPreview = { link_preview_options: { is_disabled: true } } as const
const disclosure =
  "確認發布後，作品與所有隨包提供的素材都會公開，任何人都可以存取。若有公開畫布，畫布會直接執行這個版本。"

export function projectOwner(
  message: Message,
  sender: User | undefined = message.from,
): ProjectOwner | undefined {
  const { chat, sender_chat, is_topic_message, message_thread_id } = message
  if (sender?.is_bot !== false || sender_chat) return
  if (chat.type === "private") {
    if (chat.id !== sender.id) return
  } else if ((chat.type !== "group" && chat.type !== "supergroup") || chat.id >= 0) return
  // Ordinary supergroup replies can have a thread ID without belonging to a forum topic.
  if (is_topic_message && message_thread_id === undefined) return
  const owner = {
    chatId: chat.id,
    userId: sender.id,
    ...(is_topic_message ? { topicId: message_thread_id } : {}),
  }
  return validProjectOwner(owner) ? owner : undefined
}

export function threeProjectAdmission(
  message: Message,
  botId: number,
  store: Pick<ThreeProjectStore, "boundProjectId">,
): ProjectAdmission | undefined {
  const owner = projectOwner(message)
  if (!owner) return
  const { userId, topicId } = owner
  const reply = message.reply_to_message
  const replyToBotMessageId = repliedBotMessageId(message, botId)
  if (
    replyToBotMessageId !== undefined &&
    (!reply?.from?.is_bot ||
      reply.sender_chat ||
      reply.chat.id !== owner.chatId ||
      !Number.isSafeInteger(replyToBotMessageId) ||
      replyToBotMessageId <= 0 ||
      (reply.is_topic_message &&
        (reply.message_thread_id === undefined || reply.message_thread_id !== topicId)))
  )
    return
  const projectId =
    replyToBotMessageId !== undefined ? store.boundProjectId(owner, replyToBotMessageId) : undefined
  return {
    userId,
    liveCanvas: true,
    ...(topicId !== undefined ? { topicId } : {}),
    ...(replyToBotMessageId !== undefined ? { replyToBotMessageId } : {}),
    ...(projectId ? { projectId } : {}),
  }
}

/** A live receipt is never a preview or an instruction to publish during delivery. */
export function canvasBuildReply(
  context: Context,
  receipt: Extract<ProjectPreviewReceipt, { published: unknown }>,
  text: string,
  store?: Pick<ThreeProjectStore, "activeCanvasRelease">,
  scenes?: Pick<SceneStore, "publicCanvas" | "canvasDelivery">,
) {
  const owner = context.message && projectOwner(context.message)
  const { canvasId, revision } = receipt.published
  if (owner && owner.userId === receipt.userId && owner.topicId === receipt.topicId) {
    const creator = scenes?.publicCanvas(canvasId)?.owner
    const delivery = creator && scenes?.canvasDelivery(creator, canvasId)
    if (
      creator &&
      creator.chatId === owner.chatId &&
      creator.topicId === (owner.topicId ?? null) &&
      creator.userId === (receipt.published.ownerId ?? receipt.userId) &&
      (owner.chatId < 0 || creator.userId === owner.userId) &&
      typeof delivery === "number" &&
      Number.isSafeInteger(delivery) &&
      delivery > 0
    ) {
      const release = store?.activeCanvasRelease(creator, canvasId)
      if (release?.projectId === receipt.projectId && release.revision === revision) return text
    }
  }
  return "無法確認這個版本仍在原畫布上公開。請查看原畫布的最新狀態。"
}

function topicOptions(owner: ProjectOwner) {
  return owner.topicId === undefined ? {} : { message_thread_id: owner.topicId }
}

export function projectLinkButtons(url: string) {
  return [
    { text: "開啟", url },
    { text: "下載", url: `${url.replace(/\/$/u, "")}/download` },
  ]
}

async function attachButton(
  context: Context,
  chatId: number,
  messageId: number,
  action: Action,
  token: string,
  url?: string,
): Promise<void> {
  const data = `three:${action}:${token}`
  if (Buffer.byteLength(data) > 64 || !callbackPattern.test(data)) {
    throw new Error("Invalid Three.js project callback data")
  }
  try {
    await context.api.editMessageReplyMarkup(chatId, messageId, {
      reply_markup: {
        inline_keyboard: [
          ...(url ? [projectLinkButtons(url)] : []),
          [{ text: action === "confirm" ? "發布此版本" : "撤下作品", callback_data: data }],
        ],
      },
    })
  } catch (error) {
    // Telegram does not provide a separate code for an already applied edit.
    if (
      !(error instanceof GrammyError) ||
      error.error_code !== 400 ||
      !/^Bad Request: message is not modified(?::|$)/u.test(error.description)
    )
      throw error
  }
}

type PreviewMode = "preview" | "recovery"

const failureReasons: Record<string, string> = {
  confirm: "confirmation_failed",
  withdraw: "withdrawal_failed",
  publication_notice: "published_notification_failed",
  withdrawal_notice: "withdrawn_notification_failed",
  callback_answer: "acknowledgement_failed",
}

function projectDelivery(
  logger: Logger | undefined,
  context: Context,
  mode: PreviewMode | Action | "callback",
  authorize: (owner: ProjectOwner) => void,
  isCurrent?: () => boolean,
) {
  const event = "three.project.delivery"
  const attributes = {
    "three.mode": mode,
    ...(context.msg && { "telegram.message_id": context.msg.message_id }),
  }
  let component: SpanAttributes & { "three.step": string }
  let started: number
  let endSpan: ((result: SpanAttributes) => void) | undefined
  let denied = false
  let stale = false

  function start(step: string, messageId?: number, viewport?: "desktop" | "mobile") {
    started = performance.now()
    denied = false
    component = {
      ...attributes,
      "three.step": step,
      ...(viewport && { "three.viewport": viewport }),
      ...(messageId !== undefined && { "delivery.message_id": messageId }),
    }
    if (!logger?.span) return
    // Give the exporter only the projected result, never the operation or its exception.
    const done = new Promise<SpanAttributes>((resolve) => {
      endSpan = resolve
    })
    try {
      void withLogSpan(logger, event, component, async (span) => {
        const result = await done
        if (result["operation.outcome"] === "error") setSpanError(span)
        for (const [key, value] of Object.entries(result)) span.setAttribute(key, value)
      }).catch(() => {})
    } catch {
      // Local diagnostics still work without a span.
    }
  }

  function finish(outcome: string, messageId?: number, reason?: string) {
    const result = {
      "three.duration_ms": Math.round(performance.now() - started),
      "operation.outcome": outcome,
      ...(messageId !== undefined && { "delivery.message_id": messageId }),
      ...(reason && { "three.reason": reason }),
    }
    endSpan?.(result)
    try {
      logger?.[outcome === "error" ? "warn" : "info"]("Three.js project delivery", {
        "event.name": event,
        ...component,
        ...result,
      })
    } catch {
      // Diagnostics must not interrupt or repeat a Telegram operation.
    }
  }

  start(mode === "recovery" ? "preview" : mode)
  return {
    start,
    finish,
    fail(error: unknown) {
      const step = component["three.step"]
      if (stale || isCancellation(error)) finish("cancelled", undefined, "cancelled")
      else if (denied) finish("rejected", undefined, "permission_denied")
      else if (error instanceof ApprovalError) finish("rejected", undefined, "approval_unavailable")
      else finish("error", undefined, failureReasons[step] ?? `${step}_failed`)
    },
    check(owner: ProjectOwner) {
      if (isCurrent && !isCurrent()) {
        stale = true
        throw new Error("Three.js project preview is no longer current")
      }
      try {
        authorize(owner)
      } catch (error) {
        denied = true
        throw error
      }
    },
  }
}

export async function deliverThreeProjectPreview(
  context: Context,
  store: PreviewStore,
  owner: ProjectOwner,
  buildId: string,
  sourceMessageId: number,
  isCurrent: () => boolean,
  authorize: (owner: ProjectOwner) => void,
  logger?: Logger,
  mode: PreviewMode = "preview",
): Promise<number | undefined> {
  const trace = projectDelivery(logger, context, mode, authorize, isCurrent)
  const chatId = owner.chatId
  const actor = context.message && projectOwner(context.message)
  if (
    !actor ||
    actor.chatId !== chatId ||
    actor.userId !== owner.userId ||
    actor.topicId !== owner.topicId ||
    context.message?.message_id !== sourceMessageId
  ) {
    trace.finish("rejected", undefined, "owner_mismatch")
    throw new Error("Three.js project preview requires the owner's original chat and topic")
  }
  const check = () => trace.check(owner)
  try {
    check()
    const preview = await store.preview(owner, buildId)
    check()
    if (!preview) {
      trace.finish("rejected", undefined, "preview_unavailable")
      return
    }
    trace.finish(preview.messageId === undefined ? "completed" : "reused", preview.messageId)

    const screenshots: number[] = []
    let messageId = preview.messageId
    if (messageId === undefined) {
      trace.start("validate_preview")
      if (preview.desktop.length + preview.mobile.length > threeProjectLimits.previewBytes)
        throw new Error("Project preview images are too large")
      const images = (["desktop", "mobile"] as const).map((view) => {
        const bytes = preview[view]
        const { width, height } = threeProjectLimits[view]
        const image = decodeImage(bytes.toString("base64"), {
          maxBytes: threeProjectLimits.previewBytes,
          maxDimension: Math.max(width, height),
          maxPixels: width * height,
        })
        if (image.mimeType !== "image/png") throw new Error("Project preview must be PNG")
        return { view, bytes, method: telegramImageMethod({ ...image, byteLength: bytes.length }) }
      })
      trace.finish("completed")
      const options = {
        ...topicOptions(owner),
        protect_content: true,
        reply_parameters: { message_id: sourceMessageId, allow_sending_without_reply: true },
      }
      for (const { view, bytes, method } of images) {
        trace.start("screenshot", undefined, view)
        check()
        const sent = await context.api[method](chatId, new InputFile(bytes, `${view}.png`), {
          ...options,
          caption: view === "desktop" ? "桌面預覽" : "手機預覽",
        })
        screenshots.push(sent.message_id)
        trace.finish("delivered", sent.message_id)
      }
      trace.start("disclosure")
      check()
      const audience =
        chatId < 0
          ? "群組成員都能看到這份預覽。只有建立者可以發布、修改或撤下作品。"
          : "這是私人預覽。"
      const message = await context.api.sendMessage(chatId, audience + disclosure, {
        ...options,
        ...noLinkPreview,
      })
      messageId = message.message_id
      trace.finish("delivered", messageId)
    }

    trace.start("bind_preview", messageId)
    check()
    const token = await store.bindPreview(owner, buildId, messageId, screenshots)
    trace.finish("completed")
    trace.start("confirm_button", messageId)
    check()
    await attachButton(context, chatId, messageId, "confirm", token)
    check()
    trace.finish("waiting_approval")
    return messageId
  } catch (error) {
    trace.fail(error)
    throw error
  }
}

export function registerThreeProjectCallbacks(
  bot: Bot,
  store: CallbackStore,
  authorize: (owner: ProjectOwner) => void,
  logger: Logger,
  origin?: string,
): void {
  // The Telegram runner handles updates concurrently. Avoid competing receipt sends
  // and edits in one chat; durable bindings remain the authority across restarts.
  const processing = new Set<number>()
  bot.callbackQuery(/^three:/u, async (context) => {
    const { data, message, from } = context.callbackQuery
    const [, action, token] = callbackPattern.exec(data) ?? []
    const mode = action === "confirm" || action === "withdraw" ? action : "callback"
    const trace = projectDelivery(logger, context, mode, authorize)
    const answer = async (text: string, show_alert = false) => {
      trace.start("callback_answer")
      try {
        await context.answerCallbackQuery({ text, show_alert })
        trace.finish("delivered")
      } catch (error) {
        trace.fail(error)
      }
    }
    const owner = message?.from?.id === context.me.id && projectOwner(message, from)
    if (
      !action ||
      !token ||
      Buffer.byteLength(data) > 64 ||
      !message?.from?.is_bot ||
      message.date === 0 ||
      !owner
    ) {
      trace.finish("rejected", undefined, "invalid_callback")
      await answer("此按鈕無效或已過期。", true)
      return
    }

    const check = () => trace.check(owner)
    if (processing.has(owner.chatId)) {
      trace.finish("rejected", undefined, "busy")
      await answer("正在處理，請稍後再試。")
      return
    }
    processing.add(owner.chatId)
    const messageId = message.message_id
    let saved = false
    try {
      check()
      if (action === "confirm") {
        const receipt = await store.confirm(owner, token, messageId, check)
        saved = true
        trace.finish("published", receipt.boundMessageId)
        trace.start("publication_notice")
        check()
        const url = receipt.canvasId
          ? origin && threeSceneUrl(origin, receipt.canvasId)
          : receipt.url
        let publicationId = receipt.boundMessageId
        if (publicationId === undefined) {
          const publication = await context.api.sendMessage(
            owner.chatId,
            receipt.canvasId
              ? `作品已發布到原畫布。${url ? `\n${url}` : ""}`
              : `作品已發布：\n${url}`,
            {
              ...noLinkPreview,
              ...topicOptions(owner),
              reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
            },
          )
          publicationId = publication.message_id
          trace.finish("delivered", publicationId)
          trace.start("bind_publication", publicationId)
          check()
          await store.bindPublication(
            owner,
            receipt.projectId,
            receipt.withdrawToken,
            publicationId,
          )
          trace.finish("completed")
        } else trace.finish("reused", publicationId)
        trace.start("withdraw_button", publicationId)
        check()
        await attachButton(
          context,
          owner.chatId,
          publicationId,
          "withdraw",
          receipt.withdrawToken,
          url,
        )
        trace.finish("delivered")
        await answer("作品已發布。")
      } else {
        await store.withdraw(owner, token, messageId, check)
        saved = true
        trace.finish("withdrawn", messageId)
        trace.start("withdrawal_notice", messageId)
        check()
        await context.api.editMessageText(
          owner.chatId,
          messageId,
          "作品已撤下。已開啟的頁面，以及訪客已儲存的副本或截圖，無法收回。",
          { ...noLinkPreview, reply_markup: { inline_keyboard: [] } },
        )
        trace.finish("delivered")
        await answer("作品已撤下。")
      }
    } catch (error) {
      trace.fail(error)
      if (saved) {
        await answer(
          action === "confirm"
            ? "作品已發布，但未能更新通知。請再按一次發布按鈕。"
            : "作品已撤下，但未能更新通知。",
          true,
        )
      } else {
        await answer("無法執行此操作。按鈕可能已失效，或你已沒有存取權限。", true)
      }
    } finally {
      processing.delete(owner.chatId)
    }
  })
}
