import { timingSafeEqual } from "node:crypto"
import { z } from "zod"

const encoder = new TextEncoder()
const target = {
  conversation: z.int().positive().optional(),
  requestId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
}

const command = z.discriminatedUnion("op", [
  z.strictObject({
    ...target,
    op: z.literal("submit"),
    text: z
      .string()
      .max(2048)
      .refine((text) => text.trim().length > 0),
  }),
  z.strictObject({ ...target, op: z.literal("cancel") }),
  z.strictObject({ ...target, op: z.literal("fork") }),
])

export type Command = z.infer<typeof command>

export function authorized(token: string, header: string | null) {
  return (
    /^[a-f0-9]{64}$/.test(token) &&
    header !== null &&
    /^Bearer [a-f0-9]{64}$/.test(header) &&
    timingSafeEqual(encoder.encode(header.slice(7)), encoder.encode(token))
  )
}

export async function readBounded(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
  deadline = AbortSignal.timeout(5000),
) {
  if (!body) throw new Error("Missing body")
  const reader = body.getReader()
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false })
  let text = ""
  const cancel = () => void reader.cancel().catch(() => {})
  deadline.addEventListener("abort", cancel, { once: true })
  try {
    deadline.throwIfAborted()
    for (;;) {
      const { done, value } = await reader.read()
      deadline.throwIfAborted()
      if (done) return text + decoder.decode()
      limit -= value.byteLength
      if (limit < 0) throw new Error("Body too large")
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    deadline.removeEventListener("abort", cancel)
    cancel()
  }
}

export async function parseCommand(request: Request): Promise<Command> {
  return command.parse(JSON.parse(await readBounded(request.body, 8192)))
}
