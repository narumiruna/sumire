import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import type { Update } from "grammy/types"
import { afterEach, expect, it, vi } from "vitest"
import { OutboxDoc } from "../src/agent/durable/state.js"
import { ChatSessionRegistry } from "../src/agent/session-registry.js"
import { createTelegramAgentBot } from "../src/telegram/bot.js"
import { createPiFixture } from "./helpers/pi-fixture.js"
import { createTelegramBotInfo } from "./helpers/telegram-bot-info.js"
import { telegramPayloadText } from "./helpers/telegram-payload.js"

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function setup() {
  const pi = await createPiFixture()
  const session = await pi.createSession(7)
  const registry = new ChatSessionRegistry(
    async () => session,
    pi.settings.botSessionLogDir,
    pi.logger,
    {
      control: pi.factory.control,
      replyTreeEnabled: true,
    },
  )
  const botInfo = createTelegramBotInfo()
  const publish = vi.fn(async (_text: string) => "https://morsel.example/s/article")
  const { bot } = createTelegramAgentBot(
    { ...pi.settings, botToken: "test-token" },
    registry,
    pi.logger,
    {
      control: pi.factory.control,
      botInfo,
      morselPublisher: { isConfigured: true, publish },
    },
  )
  const chat = { id: 7, type: "private" as const, first_name: "Alice" }
  const sent = new Map<number, string[]>()
  const statuses = new Map<number, number>()
  const work: Promise<void>[] = []
  const releases: Array<() => void> = []
  let next = 100
  bot.api.config.use(async (_previous, method, payload) => {
    const data = payload as Record<string, unknown>
    const id = method === "sendRichMessage" ? next++ : Number(data.message_id)
    const text = telegramPayloadText(data) ?? ""
    const source = (data.reply_parameters as { message_id?: number } | undefined)?.message_id
    if (source !== undefined) statuses.set(source, id)
    if (text) sent.set(id, [...(sent.get(id) ?? []), text])
    return {
      ok: true,
      result: {
        message_id: id,
        chat,
        from: botInfo,
        date: 1_700_000_000,
        rich_message: { blocks: [{ type: "paragraph", text }] },
      },
    } as never
  })
  const send = (id: number, text: string, replyTo?: number) => {
    const target = replyTo === undefined ? undefined : statuses.get(replyTo)
    if (replyTo !== undefined && !target) throw new Error("Missing status")
    const update: Update = {
      update_id: id,
      message: {
        message_id: id,
        date: 1_700_000_000,
        chat,
        from: { id: 7, first_name: "Alice", is_bot: false },
        text,
        ...(text.startsWith("/")
          ? {
              entities: [
                {
                  type: "bot_command" as const,
                  offset: 0,
                  length: text.split(" ")[0]?.length ?? 0,
                },
              ],
            }
          : {}),
        ...(target
          ? {
              reply_to_message: {
                message_id: target,
                date: 1_700_000_000,
                chat,
                from: botInfo,
                text: sent.get(target)?.at(-1),
                reply_to_message: undefined,
              },
            }
          : {}),
      },
    }
    const task = bot.handleUpdate(update)
    work.push(task)
    return task
  }
  const pause = () => {
    const release = pi.pauseNextRequest()
    releases.push(release)
    return release
  }
  const pending = async () => (await session.harness.snapshot(OutboxDoc, context))?.pending ?? []
  const waitForInput = async (source: number) =>
    vi.waitFor(
      async () => {
        expect((await pending()).some((item) => item.delivery.sourceMessageId === source)).toBe(
          true,
        )
      },
      { timeout: 5_000 },
    )
  cleanups.push(async () => {
    for (const release of releases) release()
    await registry.dispose()
    await Promise.allSettled(work)
    await pi.cleanup()
  })
  return {
    pi,
    registry,
    session,
    send,
    pause,
    publish,
    waitForInput,
    pending,
    statuses,
    response: (source: number) => sent.get(statuses.get(source) ?? -1)?.at(-1),
    history: (source: number) => sent.get(statuses.get(source) ?? -1)?.join("\n"),
    request: (index: number) => JSON.stringify(pi.requests[index]?.messages),
    requests: (count: number) =>
      vi.waitFor(() => expect(pi.requests).toHaveLength(count), { timeout: 5_000 }),
  }
}

it("queues an ordinary private message but still lets a reply steer the active request", async () => {
  const f = await setup()
  const release = f.pause()
  const first = f.send(1, "Original question")
  await f.requests(1)
  const plain = f.send(2, "Independent question")
  await vi.waitFor(() => expect(f.statuses.has(2)).toBe(true))
  const steer = f.send(3, "Correction to original", 1)
  await f.waitForInput(3)
  f.pi.enqueue("update_progress", { steps: [{ text: "Reading", status: "completed" }] }, false)
  f.pi.enqueueAnswer("Corrected answer")
  f.pi.enqueueAnswer("Independent answer")
  release()
  await Promise.all([first, plain, steer])
  expect(f.request(1)).toContain("Correction to original")
  expect(f.request(1)).not.toContain("Independent question")
  expect(f.request(2)).toContain("Independent question")
  expect(f.response(1)).toBe("Corrected answer")
  expect(f.response(2)).toBe("Independent answer")
  expect(f.response(3)).toContain("併入")
  expect(f.history(1)).toContain("Reading")
  expect(f.history(3)).not.toContain("Reading")
  expect(await f.pending()).toEqual([])
})

it("delivers a late steer separately even when the two answers have identical text", async () => {
  const f = await setup()
  const release = f.pause()
  const first = f.send(1, "Original question")
  await f.requests(1)
  const steer = f.send(2, "Late correction", 1)
  await f.waitForInput(2)
  f.pi.enqueueAnswer("Same answer")
  f.pi.enqueueAnswer("Same answer")
  release()
  await Promise.all([first, steer])
  expect(f.request(1)).toContain("Late correction")
  expect(f.response(1)).toBe("Same answer")
  expect(f.response(2)).toBe("Same answer")
  expect(await f.pending()).toEqual([])
})

it("routes a private status reply to the article, not the concurrent private chat", async () => {
  const f = await setup()
  const releaseMain = f.pause()
  const main = f.send(1, "Separate main task")
  await f.requests(1)
  const releaseArticle = f.pause()
  const article = f.send(2, "/f Article source")
  await f.requests(2)
  const steer = f.send(3, "Article correction", 2)
  await f.waitForInput(3)
  expect(
    (await f.pending()).find((item) => item.delivery.sourceMessageId === 3)?.sceneAdmission,
  ).toBeUndefined()
  f.pi.enqueue("update_progress", { steps: [] }, false)
  f.pi.enqueueAnswer("Corrected article")
  releaseArticle()
  await Promise.all([article, steer])
  expect(f.request(2)).toContain("Article correction")
  expect(f.request(2)).not.toContain("Separate main task")
  expect(f.publish).toHaveBeenCalledExactlyOnceWith("Corrected article")
  expect(f.response(3)).toContain("併入")
  f.pi.enqueueAnswer("Main result")
  releaseMain()
  await main
  expect(f.response(1)).toBe("Main result")
  expect(await f.pending()).toEqual([])
})

it("shows a late article correction's progress only on its own Telegram status", async () => {
  const f = await setup()
  const releaseMain = f.pause()
  const main = f.send(1, "Concurrent main question")
  await f.requests(1)
  const releaseArticle = f.pause()
  const article = f.send(2, "/f Article source")
  await f.requests(2)
  const correction = f.send(3, "Update the article", 2)
  await f.waitForInput(3)
  const releaseCorrection = f.pause()
  f.pi.enqueueAnswer("Original article")
  releaseArticle()
  await f.requests(3)
  await article
  const releaseAnswer = f.pause()
  f.pi.enqueue(
    "update_progress",
    { steps: [{ text: "Checking sources", status: "in_progress" }] },
    false,
  )
  releaseCorrection()
  await f.requests(4)
  f.pi.enqueueAnswer("Updated article")
  f.pi.enqueueAnswer("Main result")
  await vi.waitFor(() => expect(f.response(3)).toContain("Checking sources"), { timeout: 5_000 })
  releaseAnswer()
  await correction
  releaseMain()
  await main
  expect(f.history(1)).not.toContain("Checking sources")
  expect(f.history(2)).not.toContain("Checking sources")
  expect(f.response(3)).toBe("Updated article")
})

it("forwards tool activity only to the correction that owns the new run", async () => {
  const f = await setup()
  const release = f.pause()
  const main = f.send(1, "Original question")
  await f.requests(1)
  const onActivity = vi.fn()
  const onProgress = vi.fn()
  const correction = f.registry.submit(7, "First correction", {
    routing: "steer",
    replyToMessageId: f.statuses.get(1),
    delivery: { sourceMessageId: 2, statusMessageId: 101, mode: "default" },
    onActivity,
    onProgress,
  })
  await f.waitForInput(2)
  const shared = vi.fn()
  const extra = f.registry.submit(7, "Second correction", {
    routing: "steer",
    replyToMessageId: f.statuses.get(1),
    delivery: { sourceMessageId: 3, statusMessageId: 102, mode: "default" },
    onActivity: shared,
    onProgress: shared,
  })
  await f.waitForInput(3)
  const steps = [{ text: "Reading files", status: "in_progress" }]
  f.pi.enqueueAnswer("Original answer")
  f.pi.enqueue("search_chat_attachments", {}, false)
  f.pi.enqueue("update_progress", { steps }, false)
  f.pi.enqueueAnswer("Corrected answer")
  release()
  await Promise.all([main, correction, extra])
  expect(onActivity).toHaveBeenCalledWith("tool", "search_chat_attachments")
  expect(onActivity).toHaveBeenCalledWith("tool_finished", "search_chat_attachments")
  expect(onProgress).toHaveBeenCalledExactlyOnceWith(steps)
  expect(shared).not.toHaveBeenCalled()
})

it("keeps a clarification on its target while a reply to an older answer waits to navigate", async () => {
  const f = await setup()
  f.pi.enqueueAnswer("Earlier answer")
  await f.send(1, "Earlier question")
  const release = f.pause()
  const main = f.send(2, "Current question")
  await f.requests(2)
  const navigation = f.send(3, "Other branch", 1)
  await vi.waitFor(() => expect(f.statuses.has(3)).toBe(true))
  const correction = f.send(4, "Current correction", 2)
  await f.waitForInput(4)
  f.pi.enqueueAnswer("Original result")
  f.pi.enqueueAnswer("Correction result")
  f.pi.enqueueAnswer("Branch result")
  release()
  await Promise.all([main, navigation, correction])
  expect(f.request(2)).toContain("Current correction")
  expect(f.request(3)).not.toContain("Current correction")
  expect(f.request(3)).not.toContain("Current question")
  expect(f.response(3)).toBe("Branch result")
  expect(f.response(4)).toBe("Correction result")
})

it("waits for admission when the replied-to status belongs to a queued question", async () => {
  const f = await setup()
  const release = f.pause()
  const main = f.send(1, "First question")
  await f.requests(1)
  const queued = f.send(2, "Queued question")
  await vi.waitFor(() => expect(f.statuses.has(2)).toBe(true))
  const correction = f.send(3, "Queued correction", 2)
  await vi.waitFor(() => expect(f.statuses.has(3)).toBe(true))
  const next = f.pause()
  f.pi.enqueueAnswer("First result")
  release()
  await f.requests(2)
  await f.waitForInput(3)
  f.pi.enqueue("update_progress", { steps: [] }, false)
  f.pi.enqueueAnswer("Corrected result")
  next()
  await Promise.all([main, queued, correction])
  expect(f.request(1)).toContain("Queued question")
  expect(f.request(2)).toContain("Queued correction")
  expect(f.response(1)).toBe("First result")
  expect(f.response(2)).toBe("Corrected result")
  expect(f.response(3)).toContain("併入")
})

it("does not attach a failed task's queued correction to a later question", async () => {
  const f = await setup()
  const release = f.pause()
  const main = f.send(1, "Failing question")
  await f.requests(1)
  const correction = f.send(2, "Unplaced correction", 1)
  await f.waitForInput(2)
  f.pi.enqueueFailure()
  release()
  await Promise.all([main, correction])
  expect(f.response(2)).toContain("重新傳送")
  expect(await f.pending()).toEqual([])
  f.pi.enqueueAnswer("Next answer")
  await f.send(3, "Next question")
  expect(f.request(1)).not.toContain("Unplaced correction")
  expect(f.response(3)).toBe("Next answer")
})

it.each([true, false])(
  "recovers an unacknowledged correction without duplicating its source (joined=%s)",
  async (joined) => {
    const f = await setup()
    const release = f.pause()
    const first = f.session.prompt("Original question", {
      delivery: { sourceMessageId: 1, statusMessageId: 100, mode: "default" },
    })
    await f.requests(1)
    const steer = f.session.steerPending(
      100,
      "My correction",
      { sourceMessageId: 2, statusMessageId: 101, mode: "default" },
      {},
    )
    await f.waitForInput(2)
    if (joined) f.pi.enqueue("update_progress", { steps: [] }, false)
    else f.pi.enqueueAnswer("Original answer")
    f.pi.enqueueAnswer("Updated answer")
    release()
    const original = await first
    await steer
    if (!original.requestId) throw new Error("Missing delivery")
    await f.session.acknowledge(original.requestId)
    await f.session.dispose()
    const reopened = await f.pi.createSession(7)
    const delivered: string[] = []
    await reopened.recoverPending(async (answer, delivery) => {
      expect(delivery).toEqual({ sourceMessageId: 2, statusMessageId: 101, mode: "default" })
      delivered.push(answer.text)
      if (answer.requestId) await reopened.acknowledge(answer.requestId)
    })
    expect(delivered).toEqual([joined ? expect.stringContaining("併入") : "Updated answer"])
    expect(f.pi.requests).toHaveLength(2)
    expect(await reopened.hasPendingResponses()).toBe(false)
  },
)

it("delivers one late answer when two pending corrections join that run", async () => {
  const f = await setup()
  const release = f.pause()
  const first = f.send(1, "Original question")
  await f.requests(1)
  const correction = f.send(2, "First clarification", 1)
  await f.waitForInput(2)
  const extra = f.send(3, "Second clarification", 1)
  await f.waitForInput(3)
  f.pi.enqueueAnswer("Initial answer")
  f.pi.enqueue("update_progress", { steps: [] }, false)
  f.pi.enqueueAnswer("Both corrections")
  release()
  await Promise.all([first, correction, extra])
  expect(f.request(2)).toContain("First clarification")
  expect(f.request(2)).toContain("Second clarification")
  expect(f.response(1)).toBe("Initial answer")
  expect(f.response(2)).toBe("Both corrections")
  expect(f.response(3)).toContain("併入")
  expect(await f.pending()).toEqual([])
})

it("forks the exact answer when the target finishes during preparation, never the current run", async () => {
  const f = await setup()
  f.pi.enqueueAnswer("Original answer")
  await f.send(1, "Original question")
  const release = f.pause()
  const other = f.send(2, "Different task")
  await f.requests(2)
  f.pi.enqueueAnswer("Late correction answer")
  const late = await f.registry.submit(7, "Late correction", {
    routing: "steer",
    replyToMessageId: f.statuses.get(1),
    delivery: { sourceMessageId: 3, statusMessageId: 102, mode: "default" },
  })
  expect(late.text).toBe("Late correction answer")
  expect(f.request(2)).toContain("Original answer")
  expect(f.request(2)).not.toContain("Different task")
  expect(
    await f.registry.submit(7, "Unknown correction", {
      routing: "steer",
      replyToMessageId: 999,
      delivery: { sourceMessageId: 4, statusMessageId: 103, mode: "default" },
    }),
  ).toMatchObject({ kind: "no_response" })
  f.pi.enqueueAnswer("Different answer")
  release()
  await other
  expect(f.response(2)).toBe("Different answer")
  expect(f.pi.requests).toHaveLength(3)
})

it("cancels an admitted correction and a waiting question without starting another turn", async () => {
  const f = await setup()
  const release = f.pause()
  const main = f.send(1, "Cancel this")
  await f.requests(1)
  const queued = f.send(2, "Queued question")
  await vi.waitFor(() => expect(f.statuses.has(2)).toBe(true))
  const correction = f.send(3, "Pending correction", 1)
  await f.waitForInput(3)
  await f.send(4, "/cancel")
  await vi.waitFor(() => expect(f.pi.disconnectedRequests).toBe(1))
  release()
  await Promise.all([main, queued, correction])
  expect(await f.pending()).toEqual([])
  expect(f.pi.requests).toHaveLength(1)
  for (const source of [1, 2, 3]) expect(f.response(source)).toContain("取消")
})

it("waits for a queued correction to be placed before steering it", async () => {
  const f = await setup()
  const release = f.pause()
  const main = f.send(1, "Original question")
  await f.requests(1)
  const correction = f.send(2, "First clarification", 1)
  await f.waitForInput(2)
  const nested = f.send(3, "Nested clarification", 2)
  await vi.waitFor(() => expect(f.statuses.has(3)).toBe(true))
  const next = f.pause()
  f.pi.enqueueAnswer("Initial answer")
  release()
  await f.requests(2)
  await f.waitForInput(3)
  f.pi.enqueue("update_progress", { steps: [] }, false)
  f.pi.enqueueAnswer("Both clarifications")
  next()
  await Promise.all([main, correction, nested])
  expect(f.request(2)).toContain("Nested clarification")
  expect(f.response(1)).toBe("Initial answer")
  expect(f.response(2)).toBe("Both clarifications")
  expect(f.response(3)).toContain("併入")
})

it("retains attachment access in a late correction with its own attributable input", async () => {
  const f = await setup()
  const release = f.pause()
  const main = f.send(1, "Original question")
  await f.requests(1)
  const steer = f.send(2, "Search my attachments", 1)
  await f.waitForInput(2)
  f.pi.enqueueAnswer("Initial answer")
  f.pi.enqueue("search_chat_attachments", {}, false)
  f.pi.enqueueAnswer("Attachment result")
  release()
  await Promise.all([main, steer])
  expect(f.request(2)).toContain("Only indexed photos/documents")
  expect(f.response(2)).toBe("Attachment result")
})

it("recovers the next private question behind an interrupted turn", async () => {
  const f = await setup()
  const release = f.pause()
  const first = f.send(1, "Interrupted request")
  await f.requests(1)
  const second = f.send(2, "Separate saved question")
  await f.waitForInput(2)
  await f.registry.dispose()
  await Promise.allSettled([first, second])
  await vi.waitFor(() => expect(f.pi.disconnectedRequests).toBe(1))
  release()
  const reopened = await f.pi.createSession(7)
  f.pi.enqueueAnswer("Recovered first answer")
  f.pi.enqueueAnswer("Recovered second answer")
  const answers = new Map<number, string>()
  await reopened.recoverPending(async (answer, delivery) => {
    answers.set(delivery.sourceMessageId, answer.text)
    if (answer.requestId) await reopened.acknowledge(answer.requestId)
  })
  expect(answers.get(1)).toBe("Recovered first answer")
  expect(answers.get(2)).toBe("Recovered second answer")
  expect(f.request(1)).not.toContain("Separate saved question")
  expect(f.request(2)).toContain("Separate saved question")
  expect(await reopened.hasPendingResponses()).toBe(false)
})

it("resolves a persisted status before waiting on a queued private question", async () => {
  const f = await setup()
  const release = f.pause()
  const prior = f.session.prompt("Request from a previous process", {
    delivery: { sourceMessageId: 1, statusMessageId: 99, mode: "default" },
  })
  f.statuses.set(1, 99)
  await f.requests(1)
  const plain = f.send(2, "Queued private question")
  await f.waitForInput(2)
  const correction = f.send(3, "Correction to retained request", 1)
  await f.waitForInput(3)
  f.pi.enqueue("update_progress", { steps: [] }, false)
  f.pi.enqueueAnswer("Corrected retained answer")
  f.pi.enqueueAnswer("Queued answer")
  release()
  const [original] = await Promise.all([prior, plain, correction])
  expect(original.text).toBe("Corrected retained answer")
  expect(f.request(1)).toContain("Correction to retained request")
  expect(f.request(1)).not.toContain("Queued private question")
  expect(f.response(2)).toBe("Queued answer")
  expect(f.response(3)).toContain("併入")
})
