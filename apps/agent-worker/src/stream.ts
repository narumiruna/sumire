import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@earendil-works/chord/context"
import {
  AssistantEntry,
  type Conversation,
  type LiveState,
  type SettledSubmissionRecord,
  type Submission,
} from "@earendil-works/pi-durable"
import { assistantText, checkpointId } from "../../bot/src/agent/durable/entries.js"

export function streamAnswer(conversation: Conversation, input: Submission) {
  const encoder = new TextEncoder()
  const abort = new AbortController()
  const observer = withAbortSignal(abort.signal, context)

  async function deliver(controller: ReadableStreamDefaultController<Uint8Array>) {
    const send = (event: object) => {
      if (!abort.signal.aborted) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
    }
    const watch = await conversation.watch(observer)
    let result: SettledSubmissionRecord
    try {
      let previous = ""
      const partial = (live?: LiveState) => {
        if (!live?.run?.inputs.includes(input.id) || (controller.desiredSize ?? 0) <= 0) return
        const text = live.generation?.message?.content
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("")
        if (!text || text === previous) return
        send({ type: "partial", text })
        previous = text
      }
      partial(watch.value.docs["pi.live"])
      watch.start(async (call) => {
        if (call.kind === "value") partial(call.value.docs["pi.live"])
      })
      result = await input.wait(observer)
    } finally {
      await watch.stop()
    }
    if (result.type !== "input" || result.conversationId !== conversation.id)
      throw new Error("Invalid input")
    if (result.status === "unanswered") {
      send({ type: "unanswered", reason: result.reason })
    } else {
      const entry = await conversation.commit(
        (tx) => tx.entry(AssistantEntry, result.answer),
        observer,
      )
      if (entry?.conversationId !== conversation.id) throw new Error("Missing answer")
      send({ type: "answer", text: assistantText(entry), checkpoint: checkpointId(entry) })
    }
  }

  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        void deliver(controller)
          .then(() => {
            if (!abort.signal.aborted) controller.close()
          })
          .catch(() => {
            if (!abort.signal.aborted) controller.error(new Error("Stream failed"))
          })
      },
      cancel() {
        // Disconnect only the observer. An explicit, matching cancellation stops the turn.
        abort.abort()
      },
    }),
    { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } },
  )
}
