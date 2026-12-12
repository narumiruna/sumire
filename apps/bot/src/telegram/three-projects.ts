import { decodeImage } from "@narumitw/sumire-imagegen"
import { threeProjectLimits } from "@narumitw/sumire-three-projects/types"
import { type Bot, type Context, GrammyError, InputFile } from "grammy"
import type { Message, User } from "grammy/types"
import type { Logger } from "../logging.js"
import type { ThreeProjectStore } from "../three-projects/store.js"
import {
  type ProjectAdmission,
  type ProjectOwner,
  validProjectOwner,
} from "../three-projects/types.js"
import { telegramImageMethod } from "./media-delivery.js"
import { repliedBotMessageId } from "./messages.js"

type PreviewStore = Pick<ThreeProjectStore, "preview" | "bindPreview">
type CallbackStore = Pick<ThreeProjectStore, "confirm" | "bindPublication" | "withdraw">
type Action = "confirm" | "withdraw"
const callbackPattern = /^three:(confirm|withdraw):([A-Za-z0-9_-]+)$/u
const noLinkPreview = { link_preview_options: { is_disabled: true } } as const
const disclosure = "確認發布後，作品與所有隨包提供的素材都會公開，任何人都可以存取。"

function projectOwner(
  message: Message,
  sender: User | undefined = message.from,
): ProjectOwner | undefined {
  const { chat, sender_chat, is_topic_message, message_thread_id } = message
  if (!sender || sender.is_bot || sender_chat) return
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
  const replyToBotMessageId = repliedBotMessageId(message, botId)
  const projectId =
    replyToBotMessageId !== undefined ? store.boundProjectId(owner, replyToBotMessageId) : undefined
  return {
    userId,
    ...(topicId !== undefined ? { topicId } : {}),
    ...(replyToBotMessageId !== undefined ? { replyToBotMessageId } : {}),
    ...(projectId ? { projectId } : {}),
  }
}

function topicOptions(owner: ProjectOwner) {
  return owner.topicId === undefined ? {} : { message_thread_id: owner.topicId }
}

async function attachButton(
  context: Context,
  chatId: number,
  messageId: number,
  action: Action,
  token: string,
): Promise<void> {
  const data = `three:${action}:${token}`
  if (Buffer.byteLength(data) > 64 || !callbackPattern.test(data)) {
    throw new Error("Invalid Three.js project callback data")
  }
  try {
    await context.api.editMessageReplyMarkup(chatId, messageId, {
      reply_markup: {
        inline_keyboard: [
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

export async function deliverThreeProjectPreview(
  context: Context,
  store: PreviewStore,
  owner: ProjectOwner,
  buildId: string,
  sourceMessageId: number,
  isCurrent: () => boolean,
  authorize: (owner: ProjectOwner) => void,
): Promise<number | undefined> {
  const chatId = owner.chatId
  const actor = context.message && projectOwner(context.message)
  if (
    !actor ||
    actor.chatId !== chatId ||
    actor.userId !== owner.userId ||
    actor.topicId !== owner.topicId ||
    context.message?.message_id !== sourceMessageId
  ) {
    throw new Error("Three.js project preview requires the owner's original chat and topic")
  }
  const check = () => {
    if (!isCurrent()) throw new Error("Three.js project preview is no longer current")
    authorize(owner)
  }
  check()
  const preview = await store.preview(owner, buildId)
  check()
  if (!preview) return

  const screenshots: number[] = []
  let messageId = preview.messageId
  if (messageId === undefined) {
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
    const options = {
      ...topicOptions(owner),
      protect_content: true,
      reply_parameters: { message_id: sourceMessageId, allow_sending_without_reply: true },
    }
    for (const { view, bytes, method } of images) {
      check()
      const sent = await context.api[method](chatId, new InputFile(bytes, `${view}.png`), {
        ...options,
        caption: view === "desktop" ? "桌面預覽" : "手機預覽",
      })
      screenshots.push(sent.message_id)
    }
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
  }

  check()
  const token = await store.bindPreview(owner, buildId, messageId, screenshots)
  check()
  await attachButton(context, chatId, messageId, "confirm", token)
  check()
  return messageId
}

export function registerThreeProjectCallbacks(
  bot: Bot,
  store: CallbackStore,
  authorize: (owner: ProjectOwner) => void,
  logger: Logger,
): void {
  // The Telegram runner handles updates concurrently. Avoid competing receipt sends
  // and edits in one chat; durable bindings remain the authority across restarts.
  const processing = new Set<number>()
  bot.callbackQuery(/^three:/u, async (context) => {
    const { data, message, from } = context.callbackQuery
    const [, action, token] = callbackPattern.exec(data) ?? []
    const answer = async (text: string, show_alert = false) => {
      try {
        await context.answerCallbackQuery({ text, show_alert })
      } catch {
        logger.warn("Could not acknowledge Telegram Three.js project callback")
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
      await answer("此按鈕無效或已過期。", true)
      return
    }

    const check = () => authorize(owner)
    if (processing.has(owner.chatId)) {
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
        check()
        let publicationId = receipt.boundMessageId
        if (publicationId === undefined) {
          const publication = await context.api.sendMessage(
            owner.chatId,
            `作品已發布：\n${receipt.url}`,
            {
              ...noLinkPreview,
              ...topicOptions(owner),
              reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
            },
          )
          publicationId = publication.message_id
          check()
          await store.bindPublication(
            owner,
            receipt.projectId,
            receipt.withdrawToken,
            publicationId,
          )
        }
        check()
        await attachButton(context, owner.chatId, publicationId, "withdraw", receipt.withdrawToken)
        await answer("作品已發布。")
      } else {
        await store.withdraw(owner, token, messageId, check)
        saved = true
        check()
        await context.api.editMessageText(
          owner.chatId,
          messageId,
          "作品已撤下。已開啟的頁面，以及訪客已儲存的副本或截圖，無法收回。",
          { ...noLinkPreview, reply_markup: { inline_keyboard: [] } },
        )
        await answer("作品已撤下。")
      }
    } catch {
      if (saved) {
        logger.warn("Could not update Telegram Three.js project publication notice")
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
