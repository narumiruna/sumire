import { MAX_IMAGE_BYTES, MAX_INPUT_IMAGES } from "@narumitw/sumire-imagegen"
import { Api } from "grammy"
import { type Static, Type } from "typebox"
import type { Settings } from "../../config/settings.js"
import type { Logger } from "../../logging.js"
import type { ChatAttachmentIndex } from "../../telegram/chat-attachments.js"
import { downloadTelegramImage } from "../../telegram/files.js"
import type { PendingResponse } from "./state.js"

export const imageReferences = Type.Array(
  Type.Union([
    Type.Object(
      { input_image: Type.Integer({ minimum: 1, maximum: MAX_INPUT_IMAGES }) },
      { additionalProperties: false },
    ),
    Type.Object(
      { message_id: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }) },
      { additionalProperties: false },
    ),
  ]),
  { minItems: 1, maxItems: MAX_INPUT_IMAGES, uniqueItems: true },
)
export type ImageReferences = Static<typeof imageReferences>
export interface ImageSources {
  settings: Settings
  attachments: ChatAttachmentIndex
  chatId: number
  logger: Logger
}

/** Copy only selected primitive values while the durable transaction is live. */
export function selectImageReferences(request: PendingResponse, references: ImageReferences) {
  return references.map((ref) => {
    if ("input_image" in ref) {
      // The durable input has one text block followed by the images in Telegram input order.
      const block = Array.isArray(request.content) ? request.content[ref.input_image] : undefined
      if (
        !block ||
        typeof block !== "object" ||
        Array.isArray(block) ||
        block.type !== "image" ||
        typeof block.data !== "string"
      )
        throw new Error("Missing input image. Ask the user to attach or reply to the image.")
      return block.data
    }
    const actor = request.sceneAdmission
    if (!actor) throw new Error("Attachment history requires an attributable Telegram request.")
    return { topicId: actor.attachmentThreadId ?? actor.topicId, messageId: ref.message_id }
  })
}

export async function loadImageReferences(
  { settings, attachments, chatId, logger }: ImageSources,
  references: ReturnType<typeof selectImageReferences>,
  check: () => void,
  signal?: AbortSignal,
): Promise<string[]> {
  const images: string[] = []
  let remaining = MAX_IMAGE_BYTES
  let telegram: Api | undefined
  for (const ref of references) {
    check()
    const limit = Math.min(remaining, settings.botImageMaxBytes)
    let data: string
    if (typeof ref === "string") {
      data = ref
    } else {
      const record = attachments.find(chatId, ref.topicId, ref.messageId)
      if (record?.kind !== "image")
        throw new Error("Image is not indexed in this chat and topic. Ask the user to attach it.")
      try {
        telegram ??= new Api(settings.botToken)
        const image = await downloadTelegramImage(
          telegram,
          settings.botToken,
          record,
          limit,
          undefined,
          signal,
          logger,
        )
        data = image.data
      } catch {
        signal?.throwIfAborted()
        throw new Error("Unable to retrieve the selected Telegram image within the size limit.")
      }
    }
    const size = Buffer.byteLength(data, "base64")
    if (!size || size > limit) throw new Error("Image input is empty or exceeds the byte limit.")
    remaining -= size
    images.push(data)
  }
  return images
}
