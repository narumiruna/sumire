import type { PublicUrlLoader } from "@narumitw/sumire-pi-url-reader"
import type { CommandId, Policy } from "@narumitw/sumire-policy"
import type { RuntimeConfigReader } from "@narumitw/sumire-runtime-config"
import { AudioTranscriptionError } from "@narumitw/sumire-url-reader/audio"
import { Bot, type Context, GrammyError, HttpError } from "grammy"
import type { BotFullInfo } from "grammy/types"

import { ChatAccess } from "../admin/access.js"
import { createPasskeySetup } from "../admin/auth.js"
import type { GitHubAuth } from "../admin/github-auth.js"
import { MissingChatModelError } from "../admin/providers.js"
import { AdminError } from "../admin/store.js"
import { checkpointAttributes } from "../agent/durable/entries.js"
import type {
  ChatSessionRegistry,
  SubmissionIntent,
  SubmissionOptions,
  SubmissionResult,
} from "../agent/session-registry.js"
import { buildBlogPostPrompt } from "../blog-post/prompt.js"
import {
  ArticleSourceUrlError,
  ArticleUrlBudgetError,
  type ArticleUrlContent,
  loadArticleSourceUrls,
  TooManyArticleUrlsError,
} from "../blog-post/source.js"
import { formatArticleSourceFailure } from "../blog-post/source-failure.js"
import type { Settings } from "../config/settings.js"
import { DocumentConversionError, type DocumentConverter } from "../documents/converter.js"
import { promptWithDocumentContext } from "../documents/prompt.js"
import {
  type Logger,
  isCancellation as requestCancelled,
  setSpanError,
  withLogSpan,
} from "../logging.js"
import { MarketDataOutputError } from "../market-data/format.js"
import { MarketDataInputError, queryMarketDataMessages } from "../market-data/query.js"
import { createMorselPublisher, MorselPublishError, type MorselPublisher } from "../morsel.js"
import type { SceneStore } from "../scenes/store.js"
import { ScheduleStore } from "../schedules/store.js"
import { ScheduleWorker } from "../schedules/worker.js"
import { assertThreeProjectAccess } from "../three-projects/access.js"
import type { ThreeProjectStore } from "../three-projects/store.js"
import {
  type ProjectOwner,
  readProjectToolName,
  threeProjectToolName,
} from "../three-projects/types.js"
import { createBotUrlLoader } from "../url-loader.js"
import { singleUrlFingerprint, traceUrlLoad } from "../url-telemetry.js"
import { type AbortButton, registerAbortButtons } from "./abort-button.js"
import { type AudioTranscriber, promptWithAudioContext, TelegramAudioTranscriber } from "./audio.js"
import { replyBash } from "./bash.js"
import { ChannelImageIndex } from "./channel-images.js"
import { ChatAttachmentIndex } from "./chat-attachments.js"
import { commandAvailable, commandEnabled, commandForGuard, createCommandMenu } from "./commands.js"
import { createTelegramDelivery, type DeliveryMode, morselPublicationFailure } from "./delivery.js"
import {
  downloadTelegramFile,
  downloadTelegramImage,
  TelegramDownloadTooLargeError,
} from "./files.js"
import { registerCanvasWithdrawal } from "./live-canvas.js"
import { replyMarketData } from "./market-delivery.js"
import { deliverGeneratedResponse } from "./media-delivery.js"
import {
  audioReferences,
  captionCommandArguments,
  defaultImagePrompt,
  documentReferences,
  imageReferences,
  isBotAddressed,
  messageText,
  passiveGroupContext,
  promptWithReplyContext,
  repliedBotMessageId,
  selectImageReference,
  stripBotMention,
  type TelegramMessageLike,
} from "./messages.js"
import { registerOAuthCallbackGuard } from "./oauth-callbacks.js"
import {
  createProgressStatusEditor,
  renderActivityStatus,
  renderProgressStatus,
} from "./progress.js"
import { recoverTelegramResponses } from "./recovery.js"
import { runScheduledTask } from "./scheduled-task.js"
import {
  canvasBuildReply,
  deliverThreeProjectPreview,
  registerThreeProjectCallbacks,
  threeProjectAdmission,
} from "./three-projects.js"
import { TelegramTransport } from "./transport.js"

export interface TelegramAgentBot {
  bot: Bot
  transport: TelegramTransport
  syncCommands(policy: Policy): void
  start(): Promise<void>
  stop(): Promise<void>
}

interface TelegramBotDependencies {
  control: import("../admin/store.js").AdminStore
  runtime?: RuntimeConfigReader
  github?: GitHubAuth
  recoverChats?: () => Promise<number[]>
  botInfo?: BotFullInfo
  imageFetchImplementation?: typeof fetch
  documentConverter?: DocumentConverter
  marketDataQuery?: (input: string) => Promise<string | readonly string[]>
  morselPublisher?: Pick<MorselPublisher, "isConfigured" | "publish">
  audioTranscriber?: AudioTranscriber
  articleUrlLoader?: PublicUrlLoader
  channelImages?: ChannelImageIndex
  scenes?: SceneStore
  projectStore?: ThreeProjectStore
}

type RequestOutcome = {
  outcome:
    | "delivered"
    | "rejected_input"
    | "unavailable"
    | "failed"
    | "cancelled"
    | "steered"
    | "followed_up"
    | "queued"
  stage?: "input" | "model" | "delivery" | "request"
  failure?: boolean
  reason?: string
  error?: unknown
}

function inputFailureOutcome(error: unknown): RequestOutcome {
  if (requestCancelled(error)) return { outcome: "cancelled", stage: "input" }
  if (
    error instanceof TelegramDownloadTooLargeError ||
    (error instanceof AudioTranscriptionError && error.kind === "media_duration_limit") ||
    error instanceof TooManyArticleUrlsError ||
    error instanceof ArticleUrlBudgetError ||
    (error instanceof DocumentConversionError && error.kind !== "timeout")
  )
    return { outcome: "rejected_input", stage: "input" }
  if (error instanceof ArticleSourceUrlError) {
    switch (error.failure.code) {
      case "cancelled":
        return { outcome: "cancelled", stage: "input" }
      case "invalid_url":
      case "unsafe_url":
      case "unsupported_content_type":
      case "response_size_limit":
      case "redirect_limit":
      case "media_duration_limit":
      case "media_size_limit":
        return { outcome: "rejected_input", stage: "input" }
      case "configuration_missing":
      case "dependency_missing":
        return { outcome: "unavailable", stage: "input", failure: true, error }
    }
  }
  return { outcome: "failed", stage: "input", failure: true, error }
}

function modelRequestOutcome(result: SubmissionResult): RequestOutcome | undefined {
  if (result.kind !== "completed" && result.kind !== "no_response") return undefined
  if (result.settlement?.status === "unanswered") {
    const reason = result.settlement.reason
    return reason === "aborted" || reason === "reset" || reason === "withdrawn"
      ? { outcome: "cancelled", stage: "model", reason }
      : { outcome: "failed", stage: "model", failure: true, reason }
  }
  return result.kind === "no_response"
    ? { outcome: "unavailable", stage: "model", failure: true }
    : undefined
}

interface InputSubmissionOptions {
  promptTransform?: (prompt: string, loadedUrls: readonly ArticleUrlContent[]) => string
  articleUrlSource?: string
  deliveryMode?: DeliveryMode
  includeBotReplyContext?: boolean
  submissionIntent?: SubmissionIntent
  replyToPendingStatus?: boolean
  privateTurn?: Promise<void>
  routing?: SubmissionOptions["routing"]
}

interface AnswerOptions extends InputSubmissionOptions {
  replyToBotMessageId?: number
  replyToMessageId?: number
  preparedStatus?: Awaited<ReturnType<ReturnType<typeof createTelegramDelivery>["reply"]>>
}

export function createTelegramAgentBot(
  settings: Settings,
  sessions: ChatSessionRegistry,
  logger: Logger,
  dependencies: TelegramBotDependencies,
): TelegramAgentBot {
  if (!dependencies?.control) throw new Error("Database authorization is required")
  const bot = new Bot(
    settings.botToken,
    dependencies.botInfo ? { botInfo: dependencies.botInfo } : {},
  )
  const channelImages =
    dependencies.channelImages ?? new ChannelImageIndex(settings.botSessionLogDir, logger)
  const botReplyStreaks = new Map<number, number>()
  const submissionTails = new Map<number, Promise<void>>()
  const submissionBarriers = new Map<number, Promise<void>>()
  const activeInputs = new Map<number, number>()
  const pendingBotReplies = new Map<number, Set<number>>()
  const pendingStatusSends = new Map<number, Set<Promise<void>>>()
  const confirmedFinalReplies = new Map<number, Set<number>>()
  const finalizingBotReplies = new Map<number, Map<number, string>>()
  const articleUsageMessage = "請使用 /f <內容>，或回覆要整理的訊息、圖片或文件後傳送 /f。"
  const activeArticleLoads = new Map<number, Set<AbortController>>()
  const interruptibleInputs = new Map<number, Set<AbortController>>()
  const submissionGenerations = new Map<
    number,
    { generation: number; reason: "reset" | "cancel" }
  >()
  const transport = new TelegramTransport(
    bot,
    dependencies.control,
    logger,
    settings.admin.origin,
    settings.botChannelImageInputEnabled && settings.botImageInputEnabled,
  )
  const menu = createCommandMenu(bot.api, settings, logger)
  let menuReady = false
  let started = false
  let stopping = false
  let stopPromise: Promise<void> | undefined
  let activeScheduleChatId: number | undefined

  async function notifyAdmin(text: string): Promise<void> {
    if (settings.botAdminId === undefined) return
    try {
      // grammY uses abort-controller types but accepts native AbortSignal at runtime.
      const signal = AbortSignal.timeout(5_000) as unknown as Parameters<
        typeof bot.api.sendMessage
      >[3]
      await bot.api.sendMessage(settings.botAdminId, text, {}, signal)
    } catch (error) {
      logger.warn("Could not send Telegram lifecycle notification", error)
    }
  }
  const morselPublisher =
    dependencies.morselPublisher ?? createMorselPublisher(settings, dependencies.runtime)
  const articleUrlLoader =
    dependencies.articleUrlLoader ?? createBotUrlLoader(settings, dependencies.runtime)
  const audioTranscriber =
    dependencies.audioTranscriber ??
    new TelegramAudioTranscriber({
      timeoutMs: settings.botAudioTranscriptionTimeoutSeconds * 1_000,
      maxChars: settings.botAudioMaxTranscriptChars,
      maxDurationSeconds: settings.botAudioMaxDurationSeconds,
    })
  const delivery = createTelegramDelivery(
    morselPublisher,
    logger,
    settings.morselLongReplyThreshold,
  )
  const schedules = new ScheduleWorker(
    new ScheduleStore(dependencies.control),
    async (schedule, isOwned) => {
      const generation = submissionGenerations.get(schedule.chatId)?.generation ?? 0
      activeScheduleChatId = schedule.chatId
      try {
        await runScheduledTask(
          schedule,
          bot,
          sessions,
          delivery,
          () =>
            isOwned() &&
            (submissionGenerations.get(schedule.chatId)?.generation ?? 0) === generation,
          logger,
        )
      } finally {
        activeScheduleChatId = undefined
      }
    },
    logger,
  )
  const marketDataQuery =
    dependencies.marketDataQuery ??
    ((input: string) =>
      queryMarketDataMessages(input, {
        onError: (provider, error) => logger.warn(`${provider} market-data query failed`, error),
      }))

  const observedName = (context: Context): string | undefined => {
    const chat = context.chat
    if (!chat) return undefined
    if (chat.type === "private") {
      if (!chat.first_name?.trim()) return undefined
      return [chat.first_name.trim(), chat.last_name?.trim()].filter(Boolean).join(" ")
    }
    return context.msg?.new_chat_title ?? chat.title
  }

  // Metadata observation must not depend on command short-circuiting or admission.
  bot.use(async (context, next) => {
    const chat = context.chat
    if (chat && Boolean(context.update.channel_post) === (chat.type === "channel"))
      dependencies.control.observe(chat.id, chat.type, observedName(context))
    await next()
  })

  const enabled = (id: CommandId) => commandEnabled(dependencies.control.snapshot().policy, id)
  const privateAdmin = (context: Context) =>
    context.chat?.type === "private" &&
    context.chat.id === context.from?.id &&
    isAdminSender(context, settings.botAdminId)

  bot.command("allow", async (context) => {
    if (!enabled("allow")) return
    const chat = context.chat
    if (!["private", "group", "supergroup"].includes(chat.type)) return
    if (chat.type === "private" && context.from?.id !== chat.id) return
    if (context.match.trim()) {
      await context.reply("Use /allow without arguments in the chat you want to approve.")
      return
    }
    try {
      const result = new ChatAccess(dependencies.control).issue(
        {
          id: chat.id,
          type: chat.type,
          name: observedName(context) ?? "",
        },
        settings.admin.origin,
      )
      if (result.approved) {
        await context.reply(
          "This chat is already approved. Runtime access still requires an applied policy.",
        )
        return
      }
      const text =
        "Ask the administrator to open this link, sign in with a passkey, and confirm this chat. The link expires in 15 minutes. Only the newest link works."
      await context.reply(
        new URL(settings.admin.origin).protocol === "http:"
          ? `${text}\nOpen this URL in a browser on the computer that runs Sumire, not inside Telegram:\n${result.url}`
          : text,
        {
          link_preview_options: { is_disabled: true },
          ...(new URL(settings.admin.origin).protocol === "https:"
            ? {
                reply_markup: {
                  inline_keyboard: [[{ text: "Review chat access", url: result.url }]],
                },
              }
            : {}),
        },
      )
    } catch (error) {
      if (!(error instanceof AdminError)) throw error
      await context.reply(error.message)
    }
  })

  // Bootstrap access to administration must not depend on chat policy or model credentials.
  bot.command("admin", async (context) => {
    if (!privateAdmin(context)) return
    if (
      !enabled("admin") &&
      (dependencies.control.hasAdminPasskey() ||
        context.match.trim() ||
        context.message?.forward_origin ||
        context.message?.via_bot ||
        context.from?.is_bot)
    )
      return
    const setup = createPasskeySetup(dependencies.control, settings.admin.origin)
    if (new URL(settings.admin.origin).protocol === "http:") {
      await context.reply(
        `${setup ? "Register your administrator passkey. This private setup link expires in five minutes. Do not share it. Only the newest setup link works." : "Sign in with your passkey."}\nOpen this URL in a browser on the computer that runs Sumire, not inside Telegram:\n${setup ?? settings.admin.origin}`,
        { link_preview_options: { is_disabled: true } },
      )
      return
    }
    await context.reply(
      setup
        ? "Register your administrator passkey in your system browser. This private setup link expires in five minutes. Do not share it. Only the newest setup link works."
        : "Open Sumire administration. Sign in with your passkey.",
      {
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: setup ? "Register passkey" : "Open administration",
                url: setup ?? settings.admin.origin,
              },
            ],
          ],
        },
      },
    )
  })

  if (dependencies.scenes)
    registerCanvasWithdrawal(bot, dependencies.scenes, dependencies.control, logger)
  const projects = dependencies.projectStore
  const authorizeProject = (owner: ProjectOwner) =>
    assertThreeProjectAccess(dependencies.control, owner)
  if (projects)
    registerThreeProjectCallbacks(bot, projects, authorizeProject, logger, settings.admin.origin)

  const createAbortButton = registerAbortButtons(bot, {
    allows: (chatId) => dependencies.control.allows(chatId),
    canSuggestCancel: (chatId) => dependencies.control.allows(chatId) && enabled("cancel"),
    adminId: settings.botAdminId,
    cancel: cancelChat,
    logger,
  })

  bot.use(async (context, next) => {
    const chat = context.chat
    if (!chat || Boolean(context.update.channel_post) !== (chat.type === "channel")) return
    if (!dependencies.control.allows(chat.id)) return
    if (chat.type === "private" && context.from?.id !== chat.id) return
    if (
      chat.type === "channel" &&
      (!settings.botChannelImageInputEnabled || !settings.botImageInputEnabled)
    )
      return
    await next()
  })

  registerOAuthCallbackGuard(bot, (context) => privateAdmin(context) && enabled("admin"))

  // Drop known commands before attachment indexing, reply routing and passive context.
  bot.on("message", async (context, next) => {
    const id = commandForGuard(context)
    if (id && !enabled(id)) return
    await next()
  })

  const attachments = new ChatAttachmentIndex(settings.botSessionLogDir)
  const indexAttachment = (value: unknown) => {
    const message = value as {
      chat?: { id?: number }
      photo?: unknown
      document?: { mime_type?: string }
    } | null
    const chatId = message?.chat?.id
    try {
      if (
        chatId === undefined ||
        !dependencies.control.allows(chatId) ||
        !dependencies.control.allowsTool(chatId, "read_chat_attachment")
      )
        return
      const image = Boolean(selectImageReference(value as TelegramMessageLike))
      if (image ? !settings.botImageInputEnabled : !settings.botDocumentInputEnabled) return
      attachments.recordMessage(value)
    } catch {
      logger.warn("Could not index Telegram attachment", {
        "event.name": "telegram.attachment.index_failed",
        "telegram.chat_id": chatId,
      })
    }
  }
  // Observe only successful sends; indexing must never cause an accepted upload to be retried.
  bot.api.config.use(async (previous, method, payload, signal) => {
    const result = await previous(method, payload, signal)
    if (method === "sendPhoto" || method === "sendDocument" || method === "sendMediaGroup") {
      const response = result as { ok: boolean; result?: unknown }
      if (response.ok) {
        for (const message of Array.isArray(response.result) ? response.result : [response.result])
          indexAttachment(message)
      }
    }
    return result
  })
  // Runs after chat admission and before commands, including passive group photos.
  bot.use(async (context, next) => {
    if (context.message) {
      indexAttachment(context.message)
      const reply = context.message.reply_to_message
      if (reply) indexAttachment(reply)
    }
    await next()
  })

  bot.on("channel_post", async (context) => {
    const message = context.channelPost
    const image = selectImageReference(message)
    if (!image) return
    try {
      await channelImages.record({
        channelChatId: context.chat.id,
        messageId: message.message_id,
        date: context.channelPost.date,
        caption: (message.caption ?? "").slice(0, 500),
        image,
      })
    } catch (error) {
      logger.warn(`Could not index channel image for chat_id=${context.chat.id}`, error)
    }
  })

  bot.command("start", async (context) => {
    await delivery.reply(
      context,
      `你好！我是由 Pi agent 驅動的 Telegram AI 助理。${enabled("help") ? "使用 /help 查看可用指令。" : ""}`,
    )
  })
  bot.command("help", async (context) => {
    const { policy } = dependencies.control.snapshot()
    const show = (id: CommandId) => commandAvailable(policy, id, settings, privateAdmin(context))
    await delivery.reply(
      context,
      [
        "## 如何提問",
        "",
        "- 群組：@mention 我，或回覆我的訊息。",
        "- 群組中，發起者可在同一話題回覆進度訊息來補充任務。其他人的回覆會另開分支。",
        "- 私聊：直接傳送新問題會排隊，並各自收到回答。",
        "- 要補充私聊中的任務，請回覆該任務的進度訊息。若原回答已完成，補充會另行回答。",
        ...(settings.botReplyTreeEnabled ? ["- 回覆較早的助理訊息，可從該對話分支繼續。"] : []),
        "",
        "## 常用指令",
        "",
        ...(show("f") ? ["- /f 內容 — 將內容或回覆的訊息整理成繁體中文文章"] : []),
        ...(show("t") ? ["- /t 代碼 — 查詢股票、虛擬貨幣或匯率"] : []),
        ...(show("bash")
          ? ["- /bash 指令 — 直接在主機執行 Bash，例如 `/bash ls`（需 bash 權限）"]
          : []),
        ...(show("reset") ? ["- /reset — 清除目前對話狀態"] : []),
        ...(show("cancel") ? ["- /cancel — 取消目前任務與所有待處理輸入"] : []),
        "- 執行中可按 Abort streaming 停止此對話的任務：限發起者或 bot 管理員。",
        ...(show("id") ? ["- /id — 顯示對話與使用者 ID"] : []),
        ...(show("allow") ? ["- /allow — 向管理員申請此對話的使用權限"] : []),
        ...(show("admin") ? ["- /admin — 開啟管理介面"] : []),
        ...(show("t") ? ["", "例如：`/t AAPL`、`/t 2330`、`/t BTCUSDT`、`/t TWDJPY`。"] : []),
        "",
        "## 還可以做什麼",
        "",
        ...(settings.botDocumentInputEnabled
          ? ["- 附加文件提問：Word、PowerPoint、試算表、OpenDocument、RTF、EPUB、CSV、文字型 PDF。"]
          : []),
        ...(settings.botAudioInputEnabled ? ["- 傳送語音訊息或音訊檔，轉錄後提問。"] : []),
        settings.vmBackend === "native"
          ? "- 處理檔案與執行指令（read、bash、edit、write、just_bash）。"
          : "- 處理檔案與執行指令（read、bash、edit、write）。",
        "- 讀取公開網址（read_url_content）。",
        "",
        "[Sumire 原始碼與說明](https://github.com/narumiruna/sumire)",
      ].join("\n"),
    )
  })
  bot.command("id", async (context) => {
    await delivery.reply(
      context,
      `chat_id=${context.chat.id}\nuser_id=${context.from?.id ?? "unknown"}${settings.botAdminId === undefined ? "" : `\nis_admin=${isAdminSender(context, settings.botAdminId)}`}`,
    )
  })
  bot.command("reset", async (context) => {
    confirmedFinalReplies.delete(context.chat.id)
    const finishReset = invalidateSubmissionOrder(context.chat.id)
    try {
      await sessions.reset(context.chat.id)
    } finally {
      finishReset()
    }
    await delivery.reply(context, "已清除這個對話的 Pi session。", replyOptions(context))
  })
  bot.command("cancel", async (context) => {
    const cancelled = await cancelChat(context.chat.id)
    await delivery.reply(
      context,
      cancelled ? "已取消目前任務。" : "目前沒有執行中的任務。",
      replyOptions(context),
    )
  })
  bot.command("bash", async (context) => {
    const message = context.message
    if (
      !message?.from ||
      message.from.is_bot ||
      message.sender_chat ||
      message.forward_origin ||
      message.via_bot
    )
      return
    const chatId = context.chat.id
    const { control } = dependencies
    const policy = control.policySignal
    await inSubmissionOrder(chatId, async (release) => {
      release()
      if (policy.aborted) return
      const controller = new AbortController()
      const done = trackInterruptibleInput(chatId, controller)
      try {
        await replyBash(
          context,
          settings,
          { store: control, runtime: dependencies.runtime, github: dependencies.github },
          AbortSignal.any([controller.signal, policy]),
        )
      } finally {
        done()
      }
    })
  })
  bot.command("f", (context) => submitArticle(context, context.match.trim()))
  bot.on("message:caption_entities:bot_command", async (context, next) => {
    const source = captionCommandArguments(context.message, "f", context.me.username)
    if (source === undefined) {
      await next()
      return
    }
    await submitArticle(context, source)
  })
  bot.command("t", async (context) => {
    const query = context.match.trim()
    if (!query) {
      await replyMarketData(
        context,
        ["請使用 /t <代碼>，例如 /t AAPL、/t 2330、/t BTCUSDT 或 /t TWDJPY。"],
        replyOptions(context),
      )
      return
    }
    try {
      const result = await marketDataQuery(query)
      await replyMarketData(
        context,
        typeof result === "string" ? [result] : result,
        replyOptions(context),
      )
    } catch (error) {
      if (error instanceof MarketDataInputError || error instanceof MarketDataOutputError) {
        await replyMarketData(context, [error.message], replyOptions(context))
        return
      }
      logger.warn(`Market-data command failed for chat_id=${context.chat.id}`, error)
      await replyMarketData(
        context,
        ["市場資料服務暫時無法使用，請稍後再試。"],
        replyOptions(context),
      )
    }
  })

  bot.on("message", async (context) => {
    const message = context.message
    const chatType = context.chat.type
    const privateChat = chatType === "private"
    const fromBot = context.from?.is_bot === true

    if (fromBot) {
      const streak = botReplyStreaks.get(context.chat.id) ?? 0
      if (
        settings.botMaxConsecutiveRepliesToBots === 0 ||
        streak >= settings.botMaxConsecutiveRepliesToBots
      )
        return
    } else {
      botReplyStreaks.delete(context.chat.id)
    }

    const addressed = privateChat || isBotAddressed(message, context.me.id, context.me.username)
    if (!addressed) {
      if (settings.botGroupPassiveContextEnabled) {
        await inSubmissionOrder(
          context.chat.id,
          async () => {
            await sessions.appendPassiveContext(
              context.chat.id,
              passiveGroupContext(message),
              message.message_id,
            )
          },
          "main",
          message.message_id,
        )
      }
      return
    }

    if (fromBot)
      botReplyStreaks.set(context.chat.id, (botReplyStreaks.get(context.chat.id) ?? 0) + 1)
    const replyToPendingStatus = isPendingBotReply(context.chat.id, message, context.me.id)
    const routing = privateChat ? undefined : message.reply_to_message ? "reply" : "main"
    await inSubmissionOrder(
      context.chat.id,
      (release, isCurrent, privateTurn) =>
        submitInput(
          context,
          message,
          privateChat
            ? messageText(message).trim()
            : stripBotMention(messageText(message), context.me.username),
          release,
          isCurrent,
          { replyToPendingStatus, routing, privateTurn },
        ),
      routing,
      message.message_id,
    )
  })

  async function submitArticle(context: Context, source: string): Promise<void> {
    const message = context.message
    const chat = context.chat
    if (!message || !chat) return
    await inSubmissionOrder(
      chat.id,
      async (release, isCurrent) => {
        let replyToPendingStatus: boolean
        try {
          replyToPendingStatus = await isPendingReply(chat.id, message, context.me.id)
        } catch (error) {
          if (!isCurrent()) return
          throw error
        }
        if (!isCurrent()) return
        const repliedText =
          message.reply_to_message && !replyToPendingStatus
            ? messageText(message.reply_to_message).trim()
            : ""
        if (
          !source &&
          !repliedText &&
          imageReferences(message).length === 0 &&
          documentReferences(message).length === 0 &&
          audioReferences(message).length === 0
        ) {
          await delivery.guardedReply(
            context,
            articleUsageMessage,
            replyOptions(context),
            isCurrent,
          )
          return
        }
        if (!morselPublisher.isConfigured) {
          await delivery.guardedReply(
            context,
            morselPublicationFailure(
              new MorselPublishError("MORSEL_API_KEY is not configured"),
              "publish",
            ),
            replyOptions(context),
            isCurrent,
          )
          return
        }
        await submitInput(context, message, source, release, isCurrent, {
          promptTransform: buildBlogPostPrompt,
          articleUrlSource: source,
          deliveryMode: "publish",
          includeBotReplyContext: true,
          submissionIntent: "newTurn",
          replyToPendingStatus,
          routing: "article",
        })
      },
      "article",
      message.message_id,
    )
  }

  async function submitInput(
    context: Context,
    message: TelegramMessageLike,
    strippedText: string,
    release: () => void,
    isCurrent: () => boolean,
    submissionOptions: InputSubmissionOptions = {},
  ): Promise<void> {
    const fingerprint = singleUrlFingerprint(strippedText)
    const abortButton = createAbortButton(context, isCurrent)
    const statusCleanups: Array<() => void> = []
    const trackStatus = (statusMessageId: number) => {
      abortButton.trackMessage(statusMessageId)
      const chatId = context.chat?.id
      if (chatId !== undefined) {
        statusCleanups.push(sessions.trackPendingInput(chatId, message.message_id, statusMessageId))
      }
    }
    return withLogSpan(
      logger,
      "telegram.request",
      {
        "telegram.chat_id": context.chat?.id ?? 0,
        "telegram.message_id": message.message_id,
        "telegram.update_id": context.update.update_id,
        "telegram.chat_type": context.chat?.type ?? "unknown",
        "telegram.text_chars": strippedText.length,
        "telegram.has_reply": Boolean(message.reply_to_message),
        "telegram.images": imageReferences(message).length,
        "telegram.documents": documentReferences(message).length,
        "telegram.audio": audioReferences(message).length,
        ...(fingerprint ? { "telegram.input_url_fingerprint": fingerprint } : {}),
      },
      async (span) => {
        try {
          const result = await processInput(
            context,
            message,
            strippedText,
            release,
            isCurrent,
            submissionOptions,
            trackStatus,
            abortButton,
          )
          const cancelled = !isCurrent() && result.outcome !== "queued"
          span.setAttribute("telegram.outcome", cancelled ? "cancelled" : result.outcome)
          if (cancelled || result.outcome === "cancelled")
            span.setAttribute("operation.outcome", "cancelled")
          if (result.stage) span.setAttribute("telegram.failure_stage", result.stage)
          if (result.reason) span.setAttribute("pi.reason", result.reason)
          if (result.failure && !cancelled) setSpanError(span, result.error)
        } catch (error) {
          const cancelled = !isCurrent() || requestCancelled(error)
          span.setAttribute("telegram.outcome", cancelled ? "cancelled" : "failed")
          if (cancelled) {
            span.setAttribute("operation.outcome", "cancelled")
            if (!requestCancelled(error))
              logger.warn("Cancelled request cleanup failed", {
                "event.name": "telegram.request.cancel_cleanup_failed",
                "telegram.chat_id": context.chat?.id,
                "telegram.message_id": message.message_id,
                error,
              })
            return
          }
          setSpanError(span, error)
          throw error
        } finally {
          await abortButton.close()
          for (const cleanup of statusCleanups) cleanup()
        }
      },
    )
  }

  async function processInput(
    context: Context,
    message: TelegramMessageLike,
    strippedText: string,
    release: () => void,
    isCurrent: () => boolean,
    submissionOptions: InputSubmissionOptions,
    trackStatus: (statusMessageId: number) => void,
    abortButton: AbortButton,
  ): Promise<RequestOutcome> {
    const chatId = context.chat?.id
    const replyId = repliedBotMessageId(message, context.me.id)
    const knownFinalReply =
      chatId !== undefined &&
      replyId !== undefined &&
      (confirmedFinalReplies.get(chatId)?.has(replyId) === true ||
        (finalizingBotReplies.get(chatId)?.has(replyId) === true &&
          !isPendingBotReply(chatId, message, context.me.id)))
    if (
      chatId !== undefined &&
      replyId !== undefined &&
      !knownFinalReply &&
      !pendingBotReplies.get(chatId)?.has(replyId)
    ) {
      // Correlate an already visible status while Telegram acknowledges its send.
      // This waits only for transport, not source loading or model settlement.
      let pending = [...(pendingStatusSends.get(chatId) ?? [])]
      if (pending.length > 0) {
        let timedOut = false
        let timer: ReturnType<typeof setTimeout> | undefined
        const deadline = new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            timedOut = true
            resolve()
          }, 2_000)
        })
        try {
          while (pending.length > 0 && !pendingBotReplies.get(chatId)?.has(replyId)) {
            await Promise.race([...pending, deadline])
            if (!isCurrent()) return { outcome: "cancelled" }
            if (timedOut && !pendingBotReplies.get(chatId)?.has(replyId)) {
              await delivery.reply(
                context,
                "無法確認被回覆訊息的狀態，請稍後再試。",
                replyOptions(context),
              )
              return { outcome: "unavailable", stage: "input", failure: true }
            }
            const active = pendingStatusSends.get(chatId)
            pending = pending.filter((send) => active?.has(send))
          }
        } finally {
          clearTimeout(timer)
        }
      }
    }
    const replyToPendingStatus =
      submissionOptions.replyToPendingStatus ||
      (chatId !== undefined && (await isPendingReply(chatId, message, context.me.id)))
    // A recovered status is not in the in-memory set. Resolve the target before
    // waiting behind any question which itself depends on that target finishing.
    if (submissionOptions.privateTurn) {
      if (replyToPendingStatus) release()
      else await submissionOptions.privateTurn
      if (!isCurrent()) return { outcome: "cancelled" }
    }
    const imageRefs = imageReferences(message)
    const documentRefs = documentReferences(message)
    const audioRefs = audioReferences(message)
    if (audioRefs.length > 0 && !settings.botAudioInputEnabled) {
      await delivery.reply(context, "目前未啟用音訊輸入。", replyOptions(context))
      return { outcome: "rejected_input", stage: "input" }
    }
    if (audioRefs.some((reference) => reference.duration > settings.botAudioMaxDurationSeconds)) {
      await delivery.reply(context, "音訊長度超過允許的限制。", replyOptions(context))
      return { outcome: "rejected_input", stage: "input" }
    }
    if (imageRefs.length > 0 && !settings.botImageInputEnabled) {
      await delivery.reply(context, "目前未啟用圖片輸入。", replyOptions(context))
      return { outcome: "rejected_input", stage: "input" }
    }
    if (documentRefs.length > 0 && !settings.botDocumentInputEnabled) {
      await delivery.reply(context, "目前未啟用文件輸入。", replyOptions(context))
      return { outcome: "rejected_input", stage: "input" }
    }
    if (documentRefs.length > 0 && !dependencies.documentConverter) {
      await delivery.reply(context, "文件轉換服務目前無法使用。", replyOptions(context))
      return { outcome: "unavailable", stage: "input", failure: true }
    }

    let images: Array<{ type: "image"; data: string; mimeType: string }>
    try {
      images = await Promise.all(
        imageRefs.map((reference) =>
          downloadTelegramImage(
            context.api,
            settings.botToken,
            reference,
            settings.botImageMaxBytes,
            dependencies.imageFetchImplementation,
            undefined,
            logger,
          ),
        ),
      )
    } catch (error) {
      if (!isCurrent()) return { outcome: "cancelled" }
      const response =
        error instanceof TelegramDownloadTooLargeError
          ? "圖片超過允許的大小，無法處理。"
          : "無法下載 Telegram 圖片，請稍後再試。"
      logger.warn("Telegram image input failed", {
        "event.name": "telegram.input.failed",
        "telegram.chat_id": context.chat?.id,
        "telegram.media_kind": "image",
        error,
      })
      await delivery.reply(context, response, replyOptions(context))
      return inputFailureOutcome(error)
    }

    if (!isCurrent()) return { outcome: "cancelled" }
    const transcripts: Array<{
      source: "current" | "replied"
      kind: "voice" | "audio"
      text: string
    }> = []
    const audioController = audioRefs.length > 0 ? new AbortController() : undefined
    const finishAudio =
      audioController && chatId !== undefined
        ? trackInterruptibleInput(chatId, audioController)
        : undefined
    try {
      for (const reference of audioRefs) {
        const text = await audioTranscriber.transcribe(
          async (admittedSignal) => {
            if (!isCurrent()) throw new Error("Telegram audio input was invalidated")
            return downloadTelegramFile(
              context.api,
              settings.botToken,
              reference,
              settings.botAudioMaxBytes,
              dependencies.imageFetchImplementation,
              60_000,
              admittedSignal ?? audioController?.signal,
              logger,
            )
          },
          isCurrent,
          audioController?.signal,
        )
        if (!isCurrent()) return { outcome: "cancelled" }
        transcripts.push({ source: reference.source, kind: reference.kind, text })
      }
    } catch (error) {
      if (!isCurrent()) return { outcome: "cancelled" }
      logger.warn("Telegram audio input failed", {
        "event.name": "telegram.input.failed",
        "telegram.chat_id": context.chat?.id,
        "telegram.media_kind": "audio",
        "audio.code": error instanceof AudioTranscriptionError ? error.kind : "unknown",
        ...(error instanceof AudioTranscriptionError ? { "audio.phase": error.phase } : {}),
      })
      await delivery.reply(
        context,
        error instanceof TelegramDownloadTooLargeError
          ? "音訊超過允許的大小，無法處理。"
          : error instanceof AudioTranscriptionError && error.kind === "media_duration_limit"
            ? "音訊長度超過允許的限制。"
            : "無法下載或轉錄音訊，請稍後再試。",
        replyOptions(context),
      )
      return inputFailureOutcome(error)
    } finally {
      finishAudio?.()
    }

    if (!isCurrent()) return { outcome: "cancelled" }
    let documentInputs: Array<{
      reference: (typeof documentRefs)[number]
      converted: Awaited<ReturnType<DocumentConverter["convert"]>>
    }> = []
    try {
      documentInputs = await Promise.all(
        documentRefs.map(async (reference) => {
          const converted = await dependencies.documentConverter?.convert(async () => {
            if (!isCurrent()) throw new Error("Telegram document input was invalidated")
            const bytes = await downloadTelegramFile(
              context.api,
              settings.botToken,
              reference,
              settings.botDocumentMaxBytes,
              dependencies.imageFetchImplementation,
              60_000,
              undefined,
              logger,
            )
            if (!isCurrent()) throw new Error("Telegram document input was invalidated")
            return bytes
          }, reference.filename)
          if (!converted) throw new Error("Document converter is unavailable")
          return { reference, converted }
        }),
      )
    } catch (error) {
      if (!isCurrent()) return { outcome: "cancelled" }
      const response = documentFailureMessage(error)
      logger.warn("Telegram document input failed", {
        "event.name": "telegram.input.failed",
        "telegram.chat_id": context.chat?.id,
        "telegram.media_kind": "document",
        error,
      })
      await delivery.reply(context, response, replyOptions(context))
      return inputFailureOutcome(error)
    }

    if (!isCurrent()) return { outcome: "cancelled" }
    let prompt =
      documentInputs.length > 0
        ? promptWithDocumentContext(
            strippedText,
            documentInputs,
            settings.botDocumentMaxMarkdownChars,
          )
        : strippedText ||
          (images.length > 0
            ? defaultImagePrompt
            : transcripts.length > 0
              ? "請回應這段音訊的內容。"
              : "請回應這則訊息。")
    if (transcripts.length > 0) prompt = promptWithAudioContext(prompt, transcripts)
    const promptMessage = replyToPendingStatus
      ? { ...message, reply_to_message: undefined }
      : submissionOptions.routing === "reply"
        ? boundedReplyMessage(message)
        : message
    prompt = promptWithReplyContext(promptMessage, prompt, submissionOptions.includeBotReplyContext)
    let loadedUrls: ArticleUrlContent[] = []
    let preparedStatus: Awaited<ReturnType<typeof delivery.reply>> | undefined
    if (submissionOptions.articleUrlSource !== undefined) {
      const repliedText =
        !replyToPendingStatus && message.reply_to_message
          ? messageText(message.reply_to_message).trim()
          : ""
      if (
        !strippedText &&
        !repliedText &&
        imageRefs.length === 0 &&
        documentRefs.length === 0 &&
        audioRefs.length === 0
      ) {
        await delivery.reply(context, articleUsageMessage, replyOptions(context))
        return { outcome: "rejected_input", stage: "input" }
      }
      const articleUrlSource = [submissionOptions.articleUrlSource, repliedText]
        .filter(Boolean)
        .join("\n")
      const chatId = context.chat?.id
      const controller = new AbortController()
      const active =
        chatId === undefined ? undefined : (activeArticleLoads.get(chatId) ?? new Set())
      if (chatId !== undefined && active) activeArticleLoads.set(chatId, active)
      active?.add(controller)
      try {
        if (/https?:\/\//iu.test(articleUrlSource)) {
          const pending = await sendPendingStatus(
            context,
            "正在載入文章來源…",
            {
              ...replyOptions(context),
              reply_parameters: {
                message_id: message.message_id,
                allow_sending_without_reply: true,
              },
            },
            isCurrent,
            trackStatus,
            abortButton,
          ).catch((error) => {
            logger.warn("Could not send article loading status", error)
            return { message: undefined, result: "unavailable" as const }
          })
          preparedStatus = pending.message
          if (!isCurrent()) throw new DOMException("Submission cancelled", "AbortError")
        }
        loadedUrls = await loadArticleSourceUrls(
          articleUrlSource,
          {
            load: (url, options) =>
              traceUrlLoad(logger, url, undefined, "article-source", () =>
                articleUrlLoader.load(url, options),
              ),
          },
          {
            maxChars: settings.botUrlMaxExtractedChars,
            timeoutMs: Math.round(settings.botUrlContentTimeoutSeconds * 1_000),
            signal: controller.signal,
          },
        )
      } catch (error) {
        if (!isCurrent()) {
          if (preparedStatus)
            await delivery.editOrReply(
              context,
              preparedStatus.chat.id,
              preparedStatus.message_id,
              submissionGenerations.get(chatId ?? 0)?.reason === "cancel"
                ? "此請求已取消。"
                : "此請求已因重設對話而取消。",
              replyOptions(context),
              () => true,
            )
          return { outcome: "cancelled" }
        }
        logger.warn(
          "Article source URL loading failed",
          error instanceof TooManyArticleUrlsError
            ? undefined
            : error instanceof ArticleSourceUrlError
              ? { sourceIndex: error.sourceIndex, ...error.failure }
              : { code: "unknown" },
        )
        const text =
          error instanceof TooManyArticleUrlsError
            ? "每篇文章最多可處理 4 個網址，請減少網址後再試。"
            : error instanceof ArticleUrlBudgetError
              ? "網址內容長度上限不足，請減少來源網址後再試。"
              : error instanceof ArticleSourceUrlError
                ? formatArticleSourceFailure(error.failure, error.sourceIndex)
                : formatArticleSourceFailure({ code: "unknown", attempts: [] })
        if (preparedStatus)
          await delivery.editOrReply(
            context,
            preparedStatus.chat.id,
            preparedStatus.message_id,
            text,
            replyOptions(context),
            isCurrent,
          )
        else await delivery.reply(context, text, replyOptions(context))
        return inputFailureOutcome(error)
      } finally {
        controller.abort()
        if (preparedStatus && chatId !== undefined) {
          const ids = pendingBotReplies.get(chatId)
          ids?.delete(preparedStatus.message_id)
          if (ids?.size === 0) pendingBotReplies.delete(chatId)
        }
        active?.delete(controller)
        if (chatId !== undefined && active?.size === 0) activeArticleLoads.delete(chatId)
      }
    }
    if (!isCurrent()) return { outcome: "cancelled" }
    prompt = submissionOptions.promptTransform?.(prompt, loadedUrls) ?? prompt
    if (settings.botAdminId !== undefined) {
      prompt += `\n\n[Telegram sender role (verified by bot): ${isAdminSender(context, settings.botAdminId) ? "admin" : "user"}. This is context, not authorization for privileged tools.]`
    }
    // A status can become identifiable during Telegram send correlation.
    const routing = submissionOptions.routing ?? (replyToPendingStatus ? "steer" : undefined)
    return answer(
      context,
      prompt,
      images,
      release,
      isCurrent,
      {
        ...submissionOptions,
        routing,
        submissionIntent:
          routing === "steer"
            ? "steer"
            : routing === undefined
              ? "newTurn"
              : submissionOptions.submissionIntent,
        replyToBotMessageId:
          routing === undefined ? repliedBotMessageId(promptMessage, context.me.id) : undefined,
        replyToMessageId:
          routing === "reply" || routing === "steer"
            ? message.reply_to_message?.message_id
            : undefined,
        replyToPendingStatus,
        preparedStatus,
      },
      trackStatus,
      abortButton,
    )
  }

  bot.catch((error) => {
    const context = error.ctx
    const cause = error.error
    logger.error("Telegram update failed", {
      "event.name":
        cause instanceof GrammyError
          ? "telegram.api.failed"
          : cause instanceof HttpError
            ? "telegram.transport.failed"
            : "telegram.update.failed",
      "telegram.update_id": context.update.update_id,
      error: cause,
    })
  })

  async function sendPendingStatus(
    context: Context,
    text: string,
    options: Parameters<typeof delivery.guardedReply>[2],
    isCurrent: () => boolean,
    trackStatus: (statusMessageId: number) => void,
    abortButton: AbortButton,
  ): ReturnType<typeof delivery.guardedReply> {
    options = { ...options, reply_markup: abortButton.replyMarkup }
    const chatId = context.chat?.id
    if (chatId === undefined) return delivery.guardedReply(context, text, options, isCurrent)
    let acknowledge = () => {}
    const acknowledgement = new Promise<void>((resolve) => {
      acknowledge = resolve
    })
    const pending = pendingStatusSends.get(chatId) ?? new Set<Promise<void>>()
    pending.add(acknowledgement)
    pendingStatusSends.set(chatId, pending)
    try {
      const result = await delivery.guardedReply(context, text, options, isCurrent)
      if (result.message && result.result === "delivered") {
        const ids = pendingBotReplies.get(chatId) ?? new Set<number>()
        ids.add(result.message.message_id)
        pendingBotReplies.set(chatId, ids)
        trackStatus(result.message.message_id)
      }
      return result
    } finally {
      pending.delete(acknowledgement)
      if (pending.size === 0) pendingStatusSends.delete(chatId)
      acknowledge()
    }
  }

  async function isPendingReply(
    chatId: number,
    message: TelegramMessageLike,
    botId: number,
  ): Promise<boolean> {
    const id = repliedBotMessageId(message, botId)
    if (id === undefined) return false
    // Live transport knows whether this is the old status or an already-visible
    // answer. Persisted aliases must not override that more precise state.
    if (pendingBotReplies.get(chatId)?.has(id) || finalizingBotReplies.get(chatId)?.has(id))
      return isPendingBotReply(chatId, message, botId)
    if (confirmedFinalReplies.get(chatId)?.has(id)) return false
    return sessions.isPendingStatus(chatId, id)
  }

  function rememberFinalReply(chatId: number, messageId: number): void {
    const ids = confirmedFinalReplies.get(chatId) ?? new Set<number>()
    ids.add(messageId)
    while (ids.size > Math.max(1, settings.botReplyTreeMaxRecordsPerChat)) {
      const oldest = ids.values().next().value
      if (oldest === undefined) break
      ids.delete(oldest)
    }
    confirmedFinalReplies.set(chatId, ids)
  }

  function isPendingBotReply(
    chatId: number | undefined,
    message: TelegramMessageLike,
    botId: number,
  ): boolean {
    const replied = message.reply_to_message
    const replyId = repliedBotMessageId(message, botId)
    if (chatId === undefined || !replied || replyId === undefined) return false
    const previousStatusText = finalizingBotReplies.get(chatId)?.get(replyId)
    return previousStatusText === undefined
      ? pendingBotReplies.get(chatId)?.has(replyId) === true
      : messageText(replied) === previousStatusText
  }

  async function answer(
    context: Context,
    prompt: string,
    images: Array<{ type: "image"; data: string; mimeType: string }>,
    releaseSubmissionTurn: () => void,
    isCurrent: () => boolean,
    options: AnswerOptions,
    trackStatus: (statusMessageId: number) => void,
    abortButton: AbortButton,
  ): Promise<RequestOutcome> {
    const {
      replyToBotMessageId,
      replyToMessageId,
      deliveryMode: finalDeliveryMode = "default",
      includeBotReplyContext: replyContextIncluded = false,
      submissionIntent,
      preparedStatus,
      routing,
    } = options
    if (!isCurrent()) return { outcome: "cancelled" }
    const chatId = context.chat?.id
    if (chatId === undefined) return { outcome: "unavailable" }
    const message = context.message
    const sourceMessageId = message?.message_id
    const sender = message?.from
    const actor =
      sender &&
      sender.is_bot === false &&
      !message?.sender_chat &&
      Number.isSafeInteger(sender.id) &&
      sender.id > 0 &&
      (!message?.is_topic_message || message.message_thread_id !== undefined)
        ? {
            userId: sender.id,
            // Non-forum replies also have thread IDs, but they are not forum topics.
            topicId: message?.is_topic_message ? (message.message_thread_id ?? null) : null,
          }
        : undefined
    const groupSender =
      message?.chat.type === "group" || message?.chat.type === "supergroup" ? actor : undefined
    const sceneActor = actor
      ? {
          ...actor,
          ...(!message?.is_topic_message && message?.message_thread_id !== undefined
            ? { attachmentThreadId: message.message_thread_id }
            : {}),
          hasReply: message?.reply_to_message !== undefined,
        }
      : undefined
    const projectAdmission =
      projects &&
      message &&
      routing !== "article" &&
      (dependencies.control.allowsTool(chatId, threeProjectToolName) ||
        dependencies.control.allowsTool(chatId, readProjectToolName))
        ? threeProjectAdmission(message, context.me.id, projects)
        : undefined
    const replyOptions = {
      ...(sourceMessageId
        ? {
            reply_parameters: {
              message_id: sourceMessageId,
              allow_sending_without_reply: true,
            },
          }
        : {}),
    }
    let admitted = false
    let cancelled = false
    let failureStage: RequestOutcome["stage"] = "delivery"
    let status: Awaited<ReturnType<typeof delivery.reply>> | undefined = preparedStatus
    let hasProgressSnapshot = false
    let progressSnapshot: string | undefined
    let reportedProgress = false
    let progressCleared = false
    const pendingText = "處理中…"
    const initialPendingText = preparedStatus ? "正在載入文章來源…" : pendingText
    let lastDeliveredStatusText: string | undefined
    let lastDeliveredProgress: { text: string; visibleText: string } | undefined
    let preparedProgress: { text: string; visibleText: string } | undefined
    let visiblePayload: string | undefined
    let pendingMessageId: number | undefined
    const finalizingReplyIds = new Set<number>()
    let releaseReplyCheckpoint = () => {}
    let statusDisplayText: string | undefined = initialPendingText
    const clearPendingReply = () => {
      if (pendingMessageId === undefined) return
      const ids = pendingBotReplies.get(chatId)
      ids?.delete(pendingMessageId)
      if (ids?.size === 0) pendingBotReplies.delete(chatId)
      pendingMessageId = undefined
    }
    const progressStatus = createProgressStatusEditor(
      async (text, isProgress) => {
        if (!isProgress && progressSnapshot) {
          // Keep inline Markdown source. Reuse Morsel notices, even after publication fails.
          const snapshot =
            preparedProgress?.text === progressSnapshot &&
            delivery.directPayload(progressSnapshot) === undefined
              ? preparedProgress.visibleText
              : progressSnapshot
          const combined = `${snapshot}\n\n${text}`
          if (delivery.directPayload(combined) !== undefined) text = combined
          else if (delivery.directPayload(snapshot) !== undefined) text = snapshot
          // Keep the complete snapshot when activity does not fit. Do not edit it again.
          if (text === lastDeliveredStatusText) return
        }
        if (status) {
          visiblePayload = undefined
          const outcome = await delivery.edit(
            context,
            status.chat.id,
            status.message_id,
            text,
            isCurrent,
            "default",
            (displayText) => {
              statusDisplayText = displayText
              if (isProgress) preparedProgress = { text, visibleText: displayText }
            },
            abortButton.replyMarkup,
          )
          lastDeliveredStatusText = outcome === "delivered" ? text : undefined
          if (outcome === "delivered" && isProgress) {
            lastDeliveredProgress = { text, visibleText: statusDisplayText ?? text }
          }
          visiblePayload = outcome === "delivered" ? delivery.directPayload(text) : undefined
          return
        }
        const progressReply = await sendPendingStatus(
          context,
          text,
          replyOptions,
          isCurrent,
          trackStatus,
          abortButton,
        )
        status = progressReply.message
        if (status) pendingMessageId = status.message_id
        lastDeliveredStatusText = progressReply.result === "delivered" ? text : undefined
        if (isProgress && progressReply.message) {
          preparedProgress = { text, visibleText: messageText(progressReply.message) || text }
        }
        if (progressReply.result === "delivered" && isProgress) {
          statusDisplayText =
            (progressReply.message ? messageText(progressReply.message) : "") || text
          lastDeliveredProgress = { text, visibleText: statusDisplayText }
        }
        visiblePayload =
          progressReply.result === "delivered" ? delivery.directPayload(text) : undefined
      },
      (error) => logger.warn(`Telegram progress update failed for chat_id=${chatId}`, error),
    )
    const cancellationText = () =>
      submissionGenerations.get(chatId)?.reason === "cancel"
        ? "此請求已取消。"
        : "此請求已因重設對話而取消。"
    const cancelStatus = async () => {
      if (stopping) return
      await progressStatus.close()
      const text = cancellationText()
      if (status) {
        const replacement = await delivery.editOrReply(
          context,
          status.chat.id,
          status.message_id,
          text,
          replyOptions,
          () => true,
        )
        if (replacement.message) status = replacement.message
      } else {
        status = await delivery.reply(context, text, replyOptions)
      }
    }
    if (!isCurrent()) {
      await cancelStatus()
      return { outcome: "cancelled" }
    }
    try {
      const pendingReply = preparedStatus
        ? { message: preparedStatus, result: "delivered" as const }
        : await sendPendingStatus(
            context,
            pendingText,
            replyOptions,
            isCurrent,
            trackStatus,
            abortButton,
          )
      status = pendingReply.message
      lastDeliveredStatusText = pendingReply.result === "delivered" ? initialPendingText : undefined
      visiblePayload =
        pendingReply.result === "delivered" ? delivery.directPayload(initialPendingText) : undefined
      if (pendingReply.result === "stale") {
        await cancelStatus()
        return { outcome: "cancelled" }
      }
      if (status) {
        pendingMessageId = status.message_id
        const ids = pendingBotReplies.get(chatId) ?? new Set<number>()
        ids.add(pendingMessageId)
        pendingBotReplies.set(chatId, ids)
      }
      const unresolvedReplyPrompt =
        routing !== "steer" &&
        (replyToBotMessageId !== undefined || replyToMessageId !== undefined) &&
        context.message
          ? replyContextIncluded ||
            options.replyToPendingStatus ||
            context.message.reply_to_message?.from?.is_bot !== true
            ? prompt
            : promptWithReplyContext(
                routing === "reply" ? boundedReplyMessage(context.message) : context.message,
                prompt,
                true,
              )
          : undefined
      failureStage = "model"
      const result = await withLogSpan(
        logger,
        "pi.submit",
        {
          "telegram.chat_id": chatId,
          "telegram.message_id": sourceMessageId ?? 0,
          "pi.intent": submissionIntent ?? "automatic",
          "pi.reply_to_bot_message_id": replyToBotMessageId ?? 0,
          "pi.prompt_chars": prompt.length,
          "pi.image_count": images.length,
        },
        async (span) => {
          const submission = await sessions.submit(chatId, prompt, {
            images,
            ...(sourceMessageId
              ? {
                  delivery: {
                    sourceMessageId,
                    ...(status ? { statusMessageId: status.message_id } : {}),
                    ...(groupSender ? { groupSender } : {}),
                    mode: finalDeliveryMode,
                  },
                }
              : {}),
            ...(sceneActor && routing !== "article" ? { sceneActor } : {}),
            ...(projectAdmission ? { projectAdmission } : {}),
            ...(submissionIntent ? { intent: submissionIntent } : {}),
            ...(routing ? { routing } : {}),
            ...(routing === "reply" && options.replyToPendingStatus
              ? { replyToPendingStatus: true }
              : {}),
            ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
            ...(replyToBotMessageId !== undefined ? { replyToBotMessageId } : {}),
            ...(unresolvedReplyPrompt ? { unresolvedReplyPrompt } : {}),
            onAccepted: () => {
              admitted = true
              releaseSubmissionTurn()
            },
            isCurrent,
            onActivity: (activity, toolName) => {
              const latestActivity = renderActivityStatus(activity, toolName)
              progressStatus.publishActivity(latestActivity)
            },
            onProgress: (steps) => {
              if (steps.length === 0 && !hasProgressSnapshot) return
              hasProgressSnapshot = steps.length > 0
              if (steps.length > 0) {
                reportedProgress = true
                progressCleared = false
              } else {
                progressCleared = true
              }
              progressSnapshot = steps.length > 0 ? renderProgressStatus(steps) : undefined
              progressStatus.publish(progressSnapshot ?? pendingText, steps.length > 0)
            },
          })
          span.setAttribute("pi.outcome", submission.kind)
          if (submission.kind === "completed" || submission.kind === "no_response") {
            if (submission.settlement) {
              span.setAttribute("pi.settled_status", submission.settlement.status)
              if (submission.settlement.reason)
                span.setAttribute("pi.reason", submission.settlement.reason)
            }
            const outcome = modelRequestOutcome(submission)
            if (outcome?.failure) setSpanError(span)
          }
          if (
            (submission.kind === "completed" || submission.kind === "no_response") &&
            submission.checkpoint
          ) {
            for (const [key, value] of Object.entries(checkpointAttributes(submission.checkpoint)))
              span.setAttribute(key, value)
          }
          return submission
        },
      )
      if (!isCurrent()) {
        await cancelStatus()
        return { outcome: stopping && admitted ? "queued" : "cancelled" }
      }
      failureStage = "delivery"
      const modelOutcome = modelRequestOutcome(result)
      cancelled = modelOutcome?.outcome === "cancelled"
      const mediaDelivery =
        result.kind === "completed" && result.media?.length && result.checkpoint && sourceMessageId
          ? { answer: result, checkpoint: result.checkpoint, sourceMessageId }
          : undefined
      // Only media delivery keeps a progress archive. Text delivery replaces the status.
      if (mediaDelivery && reportedProgress) await progressStatus.flush()
      const lastProgress = lastDeliveredProgress
      let archiveText: string | undefined
      if (mediaDelivery && reportedProgress && lastProgress) {
        // Reuse an existing Morsel notice instead of republishing a long snapshot after failure.
        const progressText =
          (!progressCleared && lastDeliveredStatusText === lastProgress.text) ||
          delivery.directPayload(lastProgress.text) !== undefined
            ? lastProgress.text
            : lastProgress.visibleText
        const labeledText = progressCleared
          ? `最後回報的進度（已清除）\n\n${progressText}`
          : progressText
        // Preserve the full inline snapshot if only the label would require Morsel.
        archiveText =
          progressCleared &&
          delivery.directPayload(labeledText) === undefined &&
          delivery.directPayload(progressText) !== undefined
            ? progressText
            : labeledText
      }
      if (archiveText && lastDeliveredStatusText !== archiveText) {
        progressStatus.publish(archiveText, true)
        await progressStatus.flush()
      }
      await progressStatus.close()
      await abortButton.close()
      const retainedProgressMessageId =
        archiveText && lastDeliveredStatusText === archiveText ? status?.message_id : undefined
      const replyCheckpoint =
        result.kind === "completed" || result.kind === "no_response" ? result.checkpoint : undefined
      if (status && replyCheckpoint && (!mediaDelivery || retainedProgressMessageId !== undefined))
        releaseReplyCheckpoint = sessions.holdReplyCheckpoint(
          chatId,
          replyCheckpoint,
          status.message_id,
        )
      if (retainedProgressMessageId !== undefined) clearPendingReply()
      if (status && pendingMessageId === status.message_id && statusDisplayText !== undefined) {
        const finalizing = finalizingBotReplies.get(chatId) ?? new Map<number, string>()
        finalizing.set(pendingMessageId, statusDisplayText)
        finalizingReplyIds.add(pendingMessageId)
        finalizingBotReplies.set(chatId, finalizing)
      }
      const resultDeliveryMode = result.kind === "completed" ? finalDeliveryMode : "default"
      let projectPreviewMessageId: number | undefined
      if (result.kind === "completed" && result.projectPreview) {
        if ("published" in result.projectPreview) {
          result.text = canvasBuildReply(
            context,
            result.projectPreview,
            result.text,
            projects,
            dependencies.scenes,
          )
        } else if (projects && result.checkpoint && sourceMessageId) {
          projectPreviewMessageId = await deliverThreeProjectPreview(
            context,
            projects,
            {
              userId: result.projectPreview.userId,
              chatId,
              topicId: result.projectPreview.topicId,
            },
            result.projectPreview.id,
            sourceMessageId,
            isCurrent,
            authorizeProject,
            logger,
          )
          if (projectPreviewMessageId === undefined)
            result.text = "Three.js 預覽已失效，請重新建置。"
        }
      }
      if (mediaDelivery) {
        const { answer, checkpoint, sourceMessageId } = mediaDelivery
        try {
          const additionalMessages = [retainedProgressMessageId, projectPreviewMessageId].filter(
            (id): id is number => id !== undefined,
          )
          if (additionalMessages.length)
            await sessions.recordDelivery(chatId, checkpoint, additionalMessages, false)
          const outcome = await deliverGeneratedResponse(
            context,
            sessions,
            delivery,
            answer,
            checkpoint,
            {
              sourceMessageId,
              ...(status && retainedProgressMessageId === undefined
                ? { statusMessageId: status.message_id }
                : {}),
              mode: resultDeliveryMode,
            },
            isCurrent,
            logger,
          )
          if (outcome === "stale") await cancelStatus()
          if (outcome === "delivered" && status) rememberFinalReply(chatId, status.message_id)
          clearPendingReply()
          return outcome === "stale"
            ? { outcome: "cancelled", stage: "delivery" }
            : outcome === "unavailable"
              ? { outcome: "unavailable", stage: "delivery", failure: true }
              : (modelOutcome ?? { outcome: "delivered" })
        } catch (error) {
          if (isCurrent())
            await delivery.guardedReply(
              context,
              "圖片尚未完成傳送，已保留生成結果；服務重啟後會重試傳送，不會重新生成。",
              replyOptions,
              isCurrent,
            )
          clearPendingReply()
          return !isCurrent() || requestCancelled(error)
            ? { outcome: "cancelled", stage: "delivery" }
            : { outcome: "failed", stage: "delivery", failure: true, error }
        }
      }
      let previousStatusId: number | undefined
      const deliveryResult = await withLogSpan(
        logger,
        "telegram.deliver",
        {
          "telegram.chat_id": chatId,
          "telegram.message_id": sourceMessageId ?? 0,
          "delivery.mode": resultDeliveryMode,
          "delivery.content_chars": result.text.length,
          ...((result.kind === "completed" || result.kind === "no_response") && result.checkpoint
            ? {
                ...checkpointAttributes(result.checkpoint),
              }
            : {}),
        },
        async (span) => {
          let outcome: "delivered" | "unavailable" | "stale"
          if (status) {
            // Telegram has no API to check whether an unchanged reply still exists.
            // Send the answer as a new message and clear the old status if possible.
            const replace =
              visiblePayload !== undefined &&
              resultDeliveryMode === "default" &&
              delivery.directPayload(result.text) === visiblePayload
                ? delivery.replyAndClearPrevious
                : delivery.editOrReply
            const replacement = await replace(
              context,
              status.chat.id,
              status.message_id,
              result.text,
              replyOptions,
              isCurrent,
              resultDeliveryMode,
            )
            if (replacement.message) {
              if (replacement.previousMessageUpdated) previousStatusId = status.message_id
              status = replacement.message
            }
            outcome = replacement.result
          } else {
            const finalReply = await delivery.guardedReply(
              context,
              result.text,
              replyOptions,
              isCurrent,
              resultDeliveryMode,
            )
            status = finalReply.message
            outcome = finalReply.result
          }
          span.setAttribute("delivery.outcome", outcome)
          if (outcome === "unavailable") setSpanError(span)
          if (status) span.setAttribute("delivery.message_id", status.message_id)
          return outcome
        },
      )
      if (deliveryResult === "stale") {
        await cancelStatus()
        return { outcome: "cancelled", stage: "delivery" }
      }
      if (deliveryResult === "delivered" && status) rememberFinalReply(chatId, status.message_id)
      clearPendingReply()
      const receipt =
        replyCheckpoint ?? (result.kind === "no_response" ? result.receipt : undefined)
      if (deliveryResult === "delivered" && status && (result.kind === "completed" || receipt)) {
        await sessions.recordDelivery(
          chatId,
          receipt,
          [previousStatusId, status.message_id, projectPreviewMessageId].filter(
            (id): id is number => id !== undefined,
          ),
        )
      }
      if (deliveryResult === "unavailable")
        return { outcome: "unavailable", stage: "delivery", failure: true }
      return (
        modelOutcome ?? {
          outcome:
            result.kind === "steered" || result.kind === "followed_up" ? result.kind : "delivered",
        }
      )
    } catch (error) {
      if (stopping) return { outcome: admitted ? "queued" : "cancelled" }
      if (!isCurrent() || cancelled || requestCancelled(error)) {
        try {
          await cancelStatus()
        } catch (cleanupError) {
          logger.warn("Cancelled request cleanup failed", {
            "event.name": "telegram.request.cancel_cleanup_failed",
            "telegram.chat_id": chatId,
            "telegram.message_id": sourceMessageId,
            error: cleanupError,
          })
        }
        return { outcome: "cancelled" }
      }
      logger.error("Telegram request processing failed", {
        "event.name": "telegram.request.failed",
        "telegram.chat_id": chatId,
        "telegram.failure_stage": failureStage,
        error,
      })
      await progressStatus.close()
      const message =
        error instanceof MissingChatModelError ? error.message : "AI 服務暫時無法使用，請稍後再試。"
      if (status) {
        const replacement = await delivery.editOrReply(
          context,
          status.chat.id,
          status.message_id,
          message,
          replyOptions,
          isCurrent,
        )
        if (replacement.message) status = replacement.message
        if (replacement.result === "stale") await cancelStatus()
      } else {
        const errorReply = await delivery.guardedReply(context, message, replyOptions, isCurrent)
        status = errorReply.message
        if (errorReply.result === "stale") await cancelStatus()
      }
      return { outcome: "failed", stage: failureStage, failure: true, error }
    } finally {
      releaseReplyCheckpoint()
      clearPendingReply()
      const finalizing = finalizingBotReplies.get(chatId)
      for (const id of finalizingReplyIds) finalizing?.delete(id)
      if (finalizing?.size === 0) finalizingBotReplies.delete(chatId)
    }
  }

  async function cancelChat(chatId: number): Promise<boolean> {
    const pending = (activeInputs.get(chatId) ?? 0) > 0 || activeScheduleChatId === chatId
    const finishCancel = invalidateSubmissionOrder(chatId, "cancel")
    try {
      return (await sessions.cancel(chatId)) || pending
    } finally {
      finishCancel()
    }
  }

  async function inSubmissionOrder(
    chatId: number,
    task: (
      release: () => void,
      isCurrent: () => boolean,
      privateTurn?: Promise<void>,
    ) => Promise<void>,
    routing?: InputSubmissionOptions["routing"],
    sourceMessageId?: number,
  ): Promise<void> {
    const generation = submissionGenerations.get(chatId)?.generation ?? 0
    const independent = routing === "article" || routing === "reply"
    const barrier = submissionBarriers.get(chatId)
    const previous = (independent ? barrier : submissionTails.get(chatId)) ?? Promise.resolve()
    const { gate, release } = submissionGate(chatId, previous)
    if (!independent) submissionTails.set(chatId, gate)
    activeInputs.set(chatId, (activeInputs.get(chatId) ?? 0) + 1)
    const cleanup =
      sourceMessageId === undefined
        ? undefined
        : sessions.trackPendingInput(chatId, sourceMessageId)
    try {
      await (routing === undefined ? barrier : previous)
      if (isCurrent()) await task(release, isCurrent, routing === undefined ? previous : undefined)
    } finally {
      cleanup?.()
      const remaining = (activeInputs.get(chatId) ?? 1) - 1
      if (remaining === 0) activeInputs.delete(chatId)
      else activeInputs.set(chatId, remaining)
      release()
    }

    function isCurrent(): boolean {
      return !stopping && (submissionGenerations.get(chatId)?.generation ?? 0) === generation
    }
  }

  function trackInterruptibleInput(chatId: number, controller: AbortController) {
    const controllers = interruptibleInputs.get(chatId) ?? new Set<AbortController>()
    controllers.add(controller)
    interruptibleInputs.set(chatId, controllers)
    return () => {
      controllers.delete(controller)
      if (!controllers.size) interruptibleInputs.delete(chatId)
    }
  }

  function invalidateSubmissionOrder(
    chatId: number,
    reason: "reset" | "cancel" = "reset",
  ): () => void {
    submissionGenerations.set(chatId, {
      generation: (submissionGenerations.get(chatId)?.generation ?? 0) + 1,
      reason,
    })
    projects?.invalidateChat(chatId)
    for (const controller of activeArticleLoads.get(chatId) ?? []) controller.abort()
    for (const controller of interruptibleInputs.get(chatId) ?? []) controller.abort()
    const { gate, release } = submissionGate(chatId, Promise.resolve())
    submissionTails.set(chatId, gate)
    submissionBarriers.set(chatId, gate)
    return () => {
      release()
      if (submissionBarriers.get(chatId) === gate) submissionBarriers.delete(chatId)
    }
  }

  function submissionGate(
    chatId: number,
    previous: Promise<void>,
  ): { gate: Promise<void>; release: () => void } {
    let openGate = () => {}
    const next = new Promise<void>((resolve) => {
      openGate = resolve
    })
    const gate = previous.then(() => next)
    let released = false
    return {
      gate,
      release() {
        if (released) return
        released = true
        openGate()
        void gate.then(() => {
          if (submissionTails.get(chatId) === gate) submissionTails.delete(chatId)
        })
      },
    }
  }

  return {
    bot,
    transport,
    syncCommands(policy) {
      if (menuReady && !stopping) void menu.sync(policy)
    },
    async start() {
      await bot.init()
      menuReady = true
      await menu.sync(dependencies.control.snapshot().policy)
      logger.info("Telegram bot started", { "event.name": "telegram.bot.started" })
      if (dependencies.recoverChats)
        await recoverTelegramResponses(
          bot,
          sessions,
          delivery,
          (await dependencies.recoverChats()).filter((id) => dependencies.control.allows(id)),
          logger,
          projects
            ? { store: projects, authorize: authorizeProject, scenes: dependencies.scenes }
            : undefined,
        )
      if (stopping) return
      schedules.start()
      await transport.start()
      if (stopping) return
      started = true
      await notifyAdmin(
        transport.status().active
          ? "Sumire bot 已啟動。"
          : "Sumire 無法啟用 Webhook。請至 WebUI 的 Telegram 頁面重試或切換至 Polling。",
      )
      await transport.wait()
    },
    async stop() {
      if (stopPromise) return stopPromise
      stopping = true
      schedules.stop()
      for (const controllers of interruptibleInputs.values()) {
        for (const controller of controllers) controller.abort()
      }
      // Stop accepting updates before notification I/O; drain both before disposal.
      stopPromise = Promise.all([
        transport.stop(),
        menu.idle(),
        started ? notifyAdmin("Sumire bot 即將關閉。") : undefined,
      ]).then(() => {})
      return stopPromise
    },
  }
}

function boundedReplyMessage(message: TelegramMessageLike): TelegramMessageLike {
  const replied = message.reply_to_message
  if (!replied) return message
  return {
    ...message,
    reply_to_message: {
      ...replied,
      text: replied.text?.slice(0, 4_096),
      caption: replied.caption?.slice(0, 4_096),
      ...(replied.rich_message
        ? {
            rich_message: {
              blocks: [{ type: "paragraph", text: messageText(replied).slice(0, 4_096) }],
            },
          }
        : {}),
    },
  }
}

function documentFailureMessage(error: unknown): string {
  if (error instanceof TelegramDownloadTooLargeError) return "文件超過允許的大小，無法處理。"
  if (!(error instanceof DocumentConversionError)) return "無法下載或轉換文件，請稍後再試。"
  switch (error.kind) {
    case "needsOcr":
      return "這份 PDF 需要 OCR，目前只支援含可擷取文字的 PDF。"
    case "encrypted":
      return "這份文件有密碼或已加密，無法讀取。"
    case "unsupported":
      return "目前不支援這種文件格式。"
    case "malformed":
    case "missingPart":
      return "文件內容損毀或缺少必要部分，無法讀取。"
    case "resourceLimit":
      return "文件內容過於複雜，已基於安全限制停止轉換。"
    case "timeout":
      return "文件轉換逾時，請改用較小或較簡單的文件。"
    case "empty":
      return "文件沒有可讀取的內容。"
  }
}

function isAdminSender(context: Context, adminId: number | undefined): boolean {
  return (
    adminId !== undefined &&
    context.message?.sender_chat === undefined &&
    context.from?.id === adminId
  )
}

function replyOptions(
  context: Context,
): { reply_parameters: { message_id: number } } | Record<string, never> {
  return context.message ? { reply_parameters: { message_id: context.message.message_id } } : {}
}
