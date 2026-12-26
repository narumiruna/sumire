import type { Api, Bot } from "grammy"
import type { AdminStore } from "../admin/store.js"
import type { SendCanvas } from "../agent/durable/live-canvas.js"
import type { Logger } from "../logging.js"
import type { SceneStore } from "../scenes/store.js"
import { unpublishSceneToolName } from "../three-projects/types.js"
import { projectLinkButtons, projectOwner } from "./three-projects.js"

const withdraw = /^canvas:withdraw:([a-f0-9]{32})$/u

export function telegramCanvas(api: Api): SendCanvas {
  return async (owner, source, url, id, signal) => {
    const sharing =
      owner.chatId < 0 ? "原群組同一話題的成員都可以用本人帳號要求修改並發布作品。" : ""
    const message = await api.sendMessage(
      owner.chatId,
      `即時畫布：${url}\n畫布一開始是空白的，第一版通過驗證後會自動顯示。下載的 HTML 需連網，且該版本仍須公開。\n每個通過驗證的版本（含創作中的版本）和所有隨附素材都會自動公開。任何取得連結的人都能查看。\n如要修改作品，請回覆這則訊息或我對這張畫布的後續答覆。${sharing}只有建立者可以撤下畫布。`,
      {
        ...(owner.topicId !== null ? { message_thread_id: owner.topicId } : {}),
        reply_parameters: { message_id: source },
        link_preview_options: { is_disabled: true },
        reply_markup: {
          inline_keyboard: [
            projectLinkButtons(url),
            [{ text: "撤下畫布", callback_data: `canvas:withdraw:${id}` }],
          ],
        },
      },
      signal as Parameters<Api["sendMessage"]>[3],
    )
    return message.message_id
  }
}

export function registerCanvasWithdrawal(
  bot: Bot,
  scenes: SceneStore,
  control: Pick<AdminStore, "allowsTool">,
  logger: Logger,
) {
  bot.callbackQuery(withdraw, async (context) => {
    const { message, from } = context.callbackQuery
    const actor =
      message?.from?.id === context.me.id && message.date !== 0 && projectOwner(message, from)
    const owner = actor && { ...actor, topicId: actor.topicId ?? null }
    let removed = false
    try {
      if (owner && message && control.allowsTool(owner.chatId, unpublishSceneToolName)) {
        const id = context.match[1]
        const receipt = id && scenes.canvasDelivery(owner, id)
        // If Telegram accepted a send but its response was lost, allow only
        // withdrawal via that bot message, never publication or a repeated send.
        const accepted =
          receipt === "sending" &&
          message.reply_markup?.inline_keyboard.some((row) =>
            row.some(
              (button) =>
                "callback_data" in button && button.callback_data === context.callbackQuery.data,
            ),
          )
        if (id && (receipt === message.message_id || accepted)) {
          removed =
            scenes.unpublish(owner, id, `canvas:withdraw:${context.callbackQuery.id}`).status ===
            "unpublished"
        }
      }
      logger.info("Live canvas withdrawal", {
        "event.name": "three.canvas.revision",
        "three.step": "withdraw",
        "operation.outcome": removed ? "withdrawn" : "rejected",
      })
      await context.answerCallbackQuery(
        removed ? "已撤下畫布。" : "只有原聊天室和主題中的建立者可以撤下畫布。",
      )
      if (removed)
        await context.editMessageText(
          "畫布已撤下，無法再透過原連結查看作品。已開啟的頁面或已儲存的副本無法收回。",
        )
    } catch {
      logger.warn("Live canvas withdrawal failed", {
        "event.name": "three.canvas.revision",
        "three.step": removed ? "withdraw_notice" : "withdraw",
        "operation.outcome": "error",
      })
    }
  })
}
