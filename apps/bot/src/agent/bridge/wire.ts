import { createHash, timingSafeEqual } from "node:crypto"
import { z } from "zod"

// The startup inventory carries identifiers and file receipts, never prompts.
export const recoveryItem = z.object({
  requestId: z.uuid(),
  conversationId: z.int().positive(),
  relatedRequestIds: z.array(z.uuid()).optional(),
  media: z
    .array(
      z.object({
        id: z.uuid(),
        extension: z.enum(["png", "jpg", "webp"]),
        mimeType: z.string(),
        width: z.int().positive(),
        height: z.int().positive(),
        byteLength: z.int().positive(),
        sha256: z.hash("sha256"),
        taskId: z.int().positive(),
        callId: z.string(),
      }),
    )
    .optional(),
})
export const recovery = z.object({ trustKey: z.string(), pending: z.array(recoveryItem) })

const bytes = new TextEncoder()
export const limit = 64 * 1024 * 1024
const id = z.int().positive()
export const workScope = z.strictObject({
  conversationId: id,
  requests: z.array(z.uuid()).min(1).max(1024),
  taskId: id.optional(),
  callId: z.string().min(1).max(1024).optional(),
  generation: z.string().max(1024).optional(),
})
export type WorkScope = z.infer<typeof workScope>
export const envelope = z.strictObject({
  chatId: z.int().refine((id) => id !== 0),
  owner: z.uuid(),
  op: z.string().min(1).max(64),
  scope: workScope.optional(),
  data: z.unknown(),
})
export type Envelope = z.infer<typeof envelope>

export function inputDigest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

export function authenticated(token: string, header: string | undefined | null) {
  return (
    /^[a-f0-9]{64}$/.test(token) &&
    !!header &&
    /^Bearer [a-f0-9]{64}$/.test(header) &&
    timingSafeEqual(bytes.encode(header.slice(7)), bytes.encode(token))
  )
}

export async function decode(
  body: ReadableStream<Uint8Array> | null,
  max = limit,
): Promise<unknown> {
  if (!body) throw new Error("Bridge body missing")
  const reader = body.getReader()
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false })
    let value = ""
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return JSON.parse(value + decoder.decode())
      max -= chunk.value.byteLength
      if (max < 0) throw new Error("Bridge message too large")
      value += decoder.decode(chunk.value, { stream: true })
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

export async function result(response: Response) {
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Bridge request rejected (${response.status})`)
  }
  return response.status === 204 ? undefined : decode(response.body)
}

export function post(url: string, token: string, message: Envelope, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(70 * 60_000)
  const body = JSON.stringify(message)
  if (bytes.encode(body).length > limit) throw new Error("Bridge message too large")
  return fetch(url, {
    method: "POST",
    redirect: "error",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-sumire-chat": String(message.chatId),
    },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    body,
  })
}
