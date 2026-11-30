import { describe, expect, it } from "vitest"

import {
  captionCommandArguments,
  documentReferences,
  imageReferences,
  isBotAddressed,
  messageText,
  passiveGroupContext,
  promptWithReplyContext,
  repliedBotMessageId,
  stripBotMention,
} from "../src/telegram/messages.js"

describe("Telegram message normalization", () => {
  it("reads native rich replies and passive context with their link targets", () => {
    const rich_message = {
      blocks: [
        {
          type: "paragraph" as const,
          text: { type: "url" as const, text: "文件", url: "https://example.test" },
        },
      ],
    }
    expect(messageText({ message_id: 1, rich_message })).toBe("文件 (https://example.test)")
    expect(
      passiveGroupContext({ message_id: 1, rich_message, from: { username: "alice" } }),
    ).toContain("文件 (https://example.test)")
    expect(
      promptWithReplyContext(
        { message_id: 2, reply_to_message: { message_id: 1, rich_message } },
        "看法？",
      ),
    ).toContain("Type: rich_message\nMessage ID: 1\nContent: 文件 (https://example.test)")
  })

  it("detects and strips case-insensitive mentions", () => {
    const message = { message_id: 1, text: "@FakeBot 請回答" }
    expect(isBotAddressed(message, 42, "fakebot")).toBe(true)
    expect(stripBotMention(message.text, "fakebot")).toBe("請回答")
  })

  it("uses reply IDs but not username syntax when the bot has no username", () => {
    const message = { message_id: 2, text: " @undefined 請回答 " }
    expect(isBotAddressed(message, 42)).toBe(false)
    expect(
      isBotAddressed({ ...message, reply_to_message: { message_id: 1, from: { id: 42 } } }, 42),
    ).toBe(true)
    expect(stripBotMention(message.text)).toBe("@undefined 請回答")
  })

  it.each([
    ["/f 整理文件", "整理文件"],
    ["/f@undefined 整理文件", undefined],
  ])("matches only unqualified caption commands without a bot username: %s", (caption, result) => {
    expect(
      captionCommandArguments(
        {
          message_id: 1,
          caption,
          caption_entities: [{ type: "bot_command", offset: 0, length: caption.indexOf(" ") }],
        },
        "f",
      ),
    ).toBe(result)
  })

  it("extracts /f arguments from media captions addressed to this bot", () => {
    const directCaption = "/f 整理圖片"
    const addressedCaption = "/f@Test_Bot 整理文件"

    expect(
      captionCommandArguments(
        {
          message_id: 1,
          caption: directCaption,
          caption_entities: [{ type: "bot_command", offset: 0, length: 2 }],
        },
        "f",
        "test_bot",
      ),
    ).toBe("整理圖片")
    expect(
      captionCommandArguments(
        {
          message_id: 2,
          caption: addressedCaption,
          caption_entities: [{ type: "bot_command", offset: 0, length: "/f@Test_Bot".length }],
        },
        "f",
        "test_bot",
      ),
    ).toBe("整理文件")
  })

  it("rejects caption commands for other commands, bots, or non-leading entities", () => {
    expect(
      captionCommandArguments(
        {
          message_id: 1,
          caption: "/ask hello",
          caption_entities: [{ type: "bot_command", offset: 0, length: 4 }],
        },
        "f",
        "test_bot",
      ),
    ).toBeUndefined()
    expect(
      captionCommandArguments(
        {
          message_id: 2,
          caption: "/f@other_bot hello",
          caption_entities: [{ type: "bot_command", offset: 0, length: 12 }],
        },
        "f",
        "test_bot",
      ),
    ).toBeUndefined()
    expect(
      captionCommandArguments(
        {
          message_id: 3,
          caption: "prefix /f hello",
          caption_entities: [{ type: "bot_command", offset: 7, length: 2 }],
        },
        "f",
        "test_bot",
      ),
    ).toBeUndefined()
  })

  it("records unaddressed user and sender-chat messages as passive context", () => {
    expect(
      passiveGroupContext({
        message_id: 1,
        text: "我想吃牛肉麵",
        from: { id: 7, username: "alice" },
      }),
    ).toBe("[群組旁聽訊息 from @alice] 我想吃牛肉麵")
    expect(
      passiveGroupContext({
        message_id: 2,
        text: "頻道公告",
        sender_chat: { id: -100, title: "公告頻道" },
      }),
    ).toBe("[群組旁聽訊息 from 公告頻道] 頻道公告")
  })

  it("includes replied human content in the prompt", () => {
    const prompt = promptWithReplyContext(
      {
        message_id: 11,
        text: "@fakebot 怎麼看？",
        reply_to_message: {
          message_id: 10,
          date: 1_700_000_000,
          from: { id: 7, username: "alice" },
          text: "原始內容",
        },
      },
      "怎麼看？",
    )

    expect(prompt).toContain("Sender: @alice")
    expect(prompt).toContain("Message ID: 10")
    expect(prompt).toContain("Content: 原始內容")
    expect(prompt).toContain("Current user message:\n怎麼看？")
  })

  it("quotes bot replies only when unresolved reply context is requested", () => {
    const message = {
      message_id: 2,
      text: "繼續",
      reply_to_message: {
        message_id: 1,
        from: { id: 42, is_bot: true, username: "test_bot" },
        text: "較早的 bot 回覆",
      },
    }

    expect(promptWithReplyContext(message, "繼續")).toBe("繼續")
    expect(promptWithReplyContext(message, "繼續", true)).toContain("Content: 較早的 bot 回覆")
  })

  it("extracts sanitized current and replied documents without image documents or duplicates", () => {
    const references = documentReferences({
      message_id: 3,
      document: {
        file_id: "current",
        file_name: "../bad\n<name>.docx",
        mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        file_size: 10,
      },
      reply_to_message: {
        message_id: 2,
        document: {
          file_id: "replied",
          file_name: "report.csv",
          mime_type: "text/csv",
        },
      },
    })

    expect(references).toEqual([
      {
        fileId: "current",
        filename: ".._bad_name_.docx",
        mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        source: "current",
        fileSize: 10,
      },
      {
        fileId: "replied",
        filename: "report.csv",
        mediaType: "text/csv",
        source: "replied",
      },
    ])
    expect(
      documentReferences({
        message_id: 1,
        document: { file_id: "image", mime_type: "image/png" },
      }),
    ).toEqual([])
    expect(
      documentReferences({
        message_id: 2,
        document: { file_id: "same", file_name: "same.pdf" },
        reply_to_message: {
          message_id: 1,
          document: { file_id: "same", file_name: "same.pdf" },
        },
      }),
    ).toHaveLength(1)
  })

  it("identifies replies to this bot only", () => {
    const message = {
      message_id: 2,
      reply_to_message: { message_id: 1, from: { id: 42, is_bot: true } },
    }
    expect(repliedBotMessageId(message, 42)).toBe(1)
    expect(repliedBotMessageId(message, 99)).toBeUndefined()
  })

  it("selects the largest current and replied image", () => {
    const references = imageReferences({
      message_id: 2,
      photo: [
        { file_id: "small", width: 100, height: 100 },
        { file_id: "large", width: 800, height: 600, file_size: 123 },
      ],
      reply_to_message: {
        message_id: 1,
        document: { file_id: "document", file_name: "plot.webp", mime_type: "image/webp" },
      },
    })

    expect(references).toEqual([
      { fileId: "large", filename: "telegram-photo.jpg", mediaType: "image/jpeg", fileSize: 123 },
      { fileId: "document", filename: "replied-plot.webp", mediaType: "image/webp" },
    ])
  })
})
