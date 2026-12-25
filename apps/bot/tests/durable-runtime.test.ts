import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import {
  type ConversationId,
  defineExtension,
  Harness,
  UserEntry,
  wrapTool,
} from "@earendil-works/pi-durable"
import { afterEach, describe, expect, it, vi } from "vitest"
import { codingWorkspace } from "../src/agent/coding-execution.js"
import { BotSessionDoc, OutboxDoc } from "../src/agent/durable/state.js"
import { TelegramReplyIndex } from "../src/agent/reply-index.js"
import { asSessionCreator, ChatSessionRegistry } from "../src/agent/session-registry.js"
import { approvedStore } from "./helpers/admin-store.js"
import { currentConversation } from "./helpers/durable-session.js"
import { createPiFixture, toolResultText } from "./helpers/pi-fixture.js"
import { createTestSessionFactory as createPiSessionFactory } from "./helpers/session-factory.js"

const fixtures: Awaited<ReturnType<typeof createPiFixture>>[] = []
const setup = async (overrides: Parameters<typeof createPiFixture>[0] = {}) => {
  const fixture = await createPiFixture(overrides)
  fixtures.push(fixture)
  return fixture
}

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.cleanup()
})

describe("durable bot runtime", () => {
  it.each([{ tools: [] }, { tools: ["read_url_content"] }])(
    "reports only the chat's authorized tools to the model ($tools)",
    async ({ tools }) => {
      const fixture = await setup()
      const store = fixture.factory.control
      const state = store.snapshot()
      state.policy.tools = tools
      store.save(state.policy, state.revision, "7")
      store.applied(state.revision + 1, true)
      const info = vi.spyOn(fixture.logger, "info")
      const session = await fixture.createSession()
      expect(info).toHaveBeenCalledWith("Pi chat tool access", {
        "event.name": "pi.tools.configured",
        "telegram.chat_id": 123,
        "pi.session_id": session.sessionId,
        "pi.imagegen_available": false,
        "pi.imagegen_permitted": false,
        "pi.imagegen_installed": false,
        "pi.tools": tools,
        "pi.codemode_tools": [],
      })
      fixture.enqueueAnswer("Tool access checked")
      await session.prompt("list tools")
      expect(session.getActiveToolNames()).toEqual(tools)
      const request = fixture.requests[0]
      expect(JSON.stringify(request?.messages)).toContain(
        `Direct tools: ${tools.join(", ") || "none"}.`,
      )
      expect(JSON.stringify(request?.messages)).toContain(
        "Additional tools through codemode: none.",
      )
      expect(JSON.stringify(request?.messages)).toContain(
        "Skills and conversation history describe capabilities, not tool authorization.",
      )
      expect(JSON.stringify(request?.messages)).not.toContain(
        "The shared bot policy permits MCP server access.",
      )
      expect(request?.tools?.map((tool) => tool.function.name) ?? []).toEqual(tools)
      if (tools.includes("read_url_content")) {
        fixture.enqueue("read_url_content", { url: "http://127.0.0.1/" })
        await session.prompt("http://127.0.0.1/ read_url_content")
        expect(session.messages).toContainEqual(
          expect.objectContaining({
            role: "toolResult",
            toolName: "read_url_content",
            isError: true,
          }),
        )
      }
    },
  )

  it("reopens the same chat identity and transcript, accepts images, and keeps storage private", async () => {
    const fixture = await setup()
    const session = await fixture.createSession()
    const image = { type: "image" as const, mimeType: "image/png", data: "aGVsbG8=" }
    fixture.enqueueAnswer("First answer")
    expect(await session.prompt("look at this", { images: [image] })).toMatchObject({
      text: "First answer",
    })
    expect(JSON.stringify(fixture.requests[0]?.messages)).toContain(
      "data:image/png;base64,aGVsbG8=",
    )
    const id = session.sessionId
    const directory = path.dirname(session.sessionFile)
    expect((await stat(directory)).mode & 0o777).toBe(0o700)
    expect((await stat(session.sessionFile)).mode & 0o777).toBe(0o600)
    await session.dispose()
    expect(await fixture.factory.listChats()).toEqual([123])
    const reopened = await fixture.createSession()
    expect(reopened.sessionId).toBe(id)
    expect(JSON.stringify(reopened.messages)).toContain("First answer")
    fixture.enqueueAnswer("Next answer")
    await reopened.prompt("continue")
    expect(JSON.stringify(fixture.requests[1]?.messages)).toContain("look at this")
  })

  it("keeps chat identities, selected forks, and outboxes independent after reopen", async () => {
    const fixture = await setup()
    const sessions = [await fixture.createSession(123), await fixture.createSession(456)] as const
    for (const [index, session] of sessions.entries()) {
      expect(session.sessionFile).toBe(
        path.join(
          fixture.settings.botSessionLogDir,
          String([123, 456][index]),
          "durable/session.sqlite",
        ),
      )
      await session.appendPassiveContext(`Root context ${index}`)
      const checkpoint = session.getCheckpoint()
      if (!checkpoint) throw new Error("Missing root checkpoint")
      await session.appendPassiveContext(`Discarded context ${index}`)
      await session.restoreBranch(checkpoint)
      fixture.enqueueAnswer(`Pending answer ${index}`)
      await session.prompt(`Question ${index}`, {
        delivery: { sourceMessageId: 200 + index, statusMessageId: 300 + index, mode: "default" },
      })
    }
    const saved = await Promise.all(
      sessions.map(async (session) => ({
        id: session.sessionId,
        state: await session.harness.snapshot(BotSessionDoc, context),
        outbox: await session.harness.snapshot(OutboxDoc, context),
        checkpoint: session.getCheckpoint(),
      })),
    )
    expect(saved[0]?.id).not.toBe(saved[1]?.id)
    for (const item of saved) {
      expect(item.state).toMatchObject({
        sessionId: item.id,
        activeConversation: expect.any(Number),
      })
      expect(item.state?.activeConversation).not.toBe(1)
      expect(item.outbox?.pending).toHaveLength(1)
    }
    for (const session of sessions) await session.dispose()

    const reopened = [await fixture.createSession(123), await fixture.createSession(456)] as const
    for (const [index, session] of reopened.entries()) {
      expect(session.sessionId).toBe(saved[index]?.id)
      expect(await session.harness.snapshot(BotSessionDoc, context)).toEqual(saved[index]?.state)
      expect(await session.harness.snapshot(OutboxDoc, context)).toEqual(saved[index]?.outbox)
      expect(session.getCheckpoint()).toBe(saved[index]?.checkpoint)
      const transcript = JSON.stringify(session.messages)
      expect(transcript).toContain(`Root context ${index}`)
      expect(transcript).not.toContain(`Root context ${1 - index}`)
      expect(transcript).not.toContain("Discarded context")
      expect(transcript).not.toContain(`Pending answer ${1 - index}`)
    }
    for (const [index, session] of reopened.entries()) {
      const deliver = vi.fn<Parameters<typeof session.recoverPending>[0]>(
        async (answer, delivery) => {
          expect(answer).toMatchObject({
            text: `Pending answer ${index}`,
            requestId: saved[index]?.outbox?.pending[0]?.requestId,
            entryId: saved[index]?.checkpoint,
          })
          expect(delivery).toEqual({
            sourceMessageId: 200 + index,
            statusMessageId: 300 + index,
            mode: "default",
          })
          if (!answer.requestId) throw new Error("Missing recovered request ID")
          await session.acknowledge(answer.requestId)
        },
      )
      await session.recoverPending(deliver)
      expect(deliver).toHaveBeenCalledOnce()
      expect(await session.hasPendingResponses()).toBe(false)
      if (index === 0)
        expect(await reopened[1].harness.snapshot(OutboxDoc, context)).toEqual(saved[1]?.outbox)
    }
    expect(fixture.requests).toHaveLength(2)
  })

  it.each(["cancel", "reset"] as const)(
    "keeps the peer chat active and its outbox intact through targeted %s",
    async (command) => {
      const fixture = await setup()
      const sessions = new Map<number, Awaited<ReturnType<typeof fixture.createSession>>>()
      const registry = new ChatSessionRegistry(
        async (chatId) => {
          const session = await fixture.createSession(chatId)
          sessions.set(chatId, session)
          return session
        },
        fixture.settings.botSessionLogDir,
        fixture.logger,
        { control: fixture.factory.control, replyTreeEnabled: true },
      )
      let release = () => {}
      let peerWork: ReturnType<typeof registry.submit> | undefined
      try {
        for (const chatId of [123, 456]) {
          await registry.appendPassiveContext(chatId, `Branch root ${chatId}`)
          const session = sessions.get(chatId)
          const checkpoint = session?.getCheckpoint()
          if (!session || !checkpoint) throw new Error("Missing branch checkpoint")
          await session.restoreBranch(checkpoint)
          fixture.enqueueAnswer(`Saved answer ${chatId}`)
          const answer = await registry.submit(chatId, `Saved question ${chatId}`, {
            delivery: { sourceMessageId: chatId, mode: "default" },
          })
          if (answer.kind !== "completed") throw new Error("Missing pending answer")
          await registry.recordDelivery(chatId, answer.checkpoint, [chatId], false)
        }
        const target = sessions.get(123)
        const peer = sessions.get(456)
        if (!target || !peer) throw new Error("Missing chat owners")
        const peerState = await peer.harness.snapshot(BotSessionDoc, context)
        expect(peerState?.activeConversation).not.toBe(1)
        const peerOutbox = await peer.harness.snapshot(OutboxDoc, context)
        expect(peerOutbox?.pending).toHaveLength(1)
        expect(await target.hasPendingResponses()).toBe(true)
        const replyFile = (chatId: number) =>
          path.join(fixture.settings.botSessionLogDir, String(chatId), "telegram-reply-index.json")
        const targetReplies = await readFile(replyFile(123), "utf8")
        const peerReplies = await readFile(replyFile(456), "utf8")
        const peerAbort = vi.spyOn(peer, "abort")
        const peerDispose = vi.spyOn(peer, "dispose")
        release = fixture.pauseNextRequest()
        fixture.enqueueAnswer("Peer work completed")
        peerWork = registry.submit(456, "Continue peer work")
        await vi.waitFor(() => expect(fixture.requests).toHaveLength(3))

        await registry[command](123)
        expect(peer.isStreaming).toBe(true)
        expect(peerAbort).not.toHaveBeenCalled()
        expect(peerDispose).not.toHaveBeenCalled()
        expect(await peer.harness.snapshot(BotSessionDoc, context)).toEqual(peerState)
        expect(await peer.harness.snapshot(OutboxDoc, context)).toEqual(peerOutbox)
        expect(await readFile(replyFile(456), "utf8")).toBe(peerReplies)
        if (command === "reset") {
          await expect(stat(target.sessionFile)).rejects.toMatchObject({ code: "ENOENT" })
          await expect(stat(replyFile(123))).rejects.toMatchObject({ code: "ENOENT" })
        } else {
          expect(await target.hasPendingResponses()).toBe(false)
          expect(await readFile(replyFile(123), "utf8")).toBe(targetReplies)
        }

        release()
        expect(await peerWork).toMatchObject({ kind: "completed", text: "Peer work completed" })
        await registry.dispose()
        const targetReopened = await fixture.createSession(123)
        const peerReopened = await fixture.createSession(456)
        expect(targetReopened.sessionId === target.sessionId).toBe(command === "cancel")
        expect(await targetReopened.hasPendingResponses()).toBe(false)
        if (command === "reset") expect(targetReopened.messages).toEqual([])
        else expect(JSON.stringify(targetReopened.messages)).toContain("Saved question 123")
        expect(peerReopened.sessionId).toBe(peer.sessionId)
        expect(await peerReopened.harness.snapshot(BotSessionDoc, context)).toEqual(peerState)
        expect(await peerReopened.harness.snapshot(OutboxDoc, context)).toEqual(peerOutbox)
        expect(JSON.stringify(peerReopened.messages)).toContain("Peer work completed")
        expect(JSON.stringify(peerReopened.messages)).not.toContain("Saved question 123")
        expect(fixture.requests).toHaveLength(3)
      } finally {
        release()
        await peerWork
        await registry.dispose()
      }
    },
  )

  it("detaches commit observations on branch restore and shutdown", async () => {
    const openHarness = Harness.open.bind(Harness)
    const detaches: (() => void)[] = []
    const restores: (() => void)[] = []
    const open = vi.spyOn(Harness, "open").mockImplementation(async (...args) => {
      const harness = await openHarness(...args)
      const observeCommits = harness.observeCommits.bind(harness)
      const observe = vi.spyOn(harness, "observeCommits").mockImplementation((observer) => {
        const observation = observeCommits(observer)
        const detach = vi.fn(() => observation.detach())
        detaches.push(detach)
        return { detach }
      })
      restores.push(() => observe.mockRestore())
      return harness
    })
    try {
      const fixture = await setup()
      const session = await fixture.createSession()
      expect(detaches).toHaveLength(1)
      await session.appendPassiveContext("Branch checkpoint")
      await session.waitForIdle()
      const checkpoint = session.getCheckpoint()
      if (!checkpoint) throw new Error("Missing branch checkpoint")
      await session.restoreBranch(checkpoint)
      expect(detaches).toHaveLength(2)
      expect(detaches[0]).toHaveBeenCalledOnce()
      expect(detaches[1]).not.toHaveBeenCalled()
      await session.dispose()
      await session.dispose()
      expect(detaches[1]).toHaveBeenCalledOnce()
    } finally {
      for (const restore of restores) restore()
      open.mockRestore()
    }
  })

  it("keeps active context beyond the view window and drops it after reset", async () => {
    const fixture = await setup()
    const session = await fixture.createSession()
    const conversation = await currentConversation(session)
    const completions: unknown[] = []
    const unsubscribe = session.subscribe((event) => {
      if (event.type === "message_end") completions.push(event.message)
    })
    await conversation.commit(async (tx) => {
      for (let index = 0; index < 120; index++) {
        await tx.appendEntry(UserEntry, conversation.id, {
          model: [
            {
              role: "user",
              content: [{ type: "text", text: `History ${index}` }],
              timestamp: index,
            },
          ],
        })
      }
    }, context)
    await vi.waitFor(() => expect(session.messages).toHaveLength(120))
    expect(session.messages[0]).toMatchObject({ content: [{ type: "text", text: "History 0" }] })
    expect(completions).toEqual(session.messages)
    unsubscribe()

    await conversation.reset(undefined, context)
    await vi.waitFor(() => expect(session.messages).toEqual([]))
    fixture.enqueueAnswer("After reset")
    await session.prompt("Continue with new context")
    expect(JSON.stringify(fixture.requests[0]?.messages)).not.toContain("History 0")
    expect(session.messages.filter((message) => message.role === "user")).toHaveLength(1)
  })

  it("delivers structured progress from the durable tool to the host", async () => {
    const fixture = await setup()
    const session = await fixture.createSession()
    const registry = new ChatSessionRegistry(
      async () => session,
      fixture.settings.botSessionLogDir,
      fixture.logger,
      { control: approvedStore([123]) },
    )
    const steps = [
      { text: "Inspect", status: "completed" },
      { text: "Implement", status: "in_progress" },
      { text: "Deploy — waiting for approval", status: "blocked" },
    ]
    const updates: unknown[] = []
    const events: string[] = []
    try {
      fixture.enqueue("update_progress", { steps })
      expect(
        await registry.submit(123, "work", {
          onProgress: (snapshot) => {
            updates.push(snapshot)
            events.push("progress")
          },
          onActivity: (activity) => events.push(activity),
        }),
      ).toMatchObject({ kind: "completed" })
      await vi.waitFor(() => expect(updates).toEqual([steps]))
      expect(events.slice(events.indexOf("progress") + 1)).toContain("model")
      const schema = fixture.requests[0]?.tools.find(
        (tool) => tool.function.name === "update_progress",
      )?.function.parameters
      expect(JSON.stringify(schema)).not.toContain('"reason"')
    } finally {
      await registry.dispose()
    }
  })

  it("acknowledges delivered responses even when reply-tree routing is disabled", async () => {
    const fixture = await setup()
    const session = await fixture.createSession()
    const registry = new ChatSessionRegistry(
      async () => session,
      fixture.settings.botSessionLogDir,
      fixture.logger,
      { control: approvedStore([1, 2, 7, 8, 123, 456, -100]) },
    )
    try {
      fixture.enqueueAnswer("Answer")
      const result = await registry.submit(123, "question", {
        delivery: { sourceMessageId: 11, statusMessageId: 12, mode: "default" },
      })
      expect((await session.harness.snapshot(OutboxDoc, context))?.pending).toHaveLength(1)
      if (result.kind !== "completed") throw new Error("Missing answer")
      await registry.recordDelivery(123, result.checkpoint, [12])
      expect((await session.harness.snapshot(OutboxDoc, context))?.pending).toEqual([])
    } finally {
      await registry.dispose()
    }
  })

  it("resumes an interrupted model request and recovers its saved Telegram delivery without duplicating input", async () => {
    const fixture = await setup()
    const session = await fixture.createSession()
    const release = fixture.pauseNextRequest()
    fixture.enqueueAnswer("Recovered response")
    const pending = session
      .prompt("persisted input", {
        delivery: { sourceMessageId: 21, statusMessageId: 22, mode: "publish" },
      })
      .catch(() => undefined)
    try {
      await vi.waitFor(() => expect(fixture.requests).toHaveLength(1))
      await session.dispose()
      await pending
      await vi.waitFor(() => expect(fixture.disconnectedRequests).toBe(1))
      release()
      const reopened = await fixture.createSession()
      const delivered: string[] = []
      await reopened.recoverPending(async (answer, delivery) => {
        expect(delivery).toEqual({ sourceMessageId: 21, statusMessageId: 22, mode: "publish" })
        expect(answer.entryId).toBeDefined()
        delivered.push(answer.text)
        if (answer.requestId) await reopened.acknowledge(answer.requestId)
      })
      expect(delivered).toEqual(["Recovered response"])
      expect(reopened.messages.filter((message) => message.role === "user")).toHaveLength(1)
      expect((await reopened.harness.snapshot(OutboxDoc, context))?.pending).toEqual([])
    } finally {
      release()
    }
  })

  it("configures unsent child conversations with the shared model before resuming the outbox", async () => {
    const fixture = await setup()
    const first = await fixture.createSession()
    const child = await first.harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: "old", modelId: "obsolete" }, thinkingLevel: "high" },
      },
      context,
    )
    await first.harness.commit(async (tx) => {
      ;(await tx.doc(OutboxDoc)).pending.push({
        requestId: "old-child",
        conversationId: child.id,
        content: "Unsent child input",
        delivery: { sourceMessageId: 1, mode: "default" },
      })
    }, context)
    await first.dispose()

    const reopened = await fixture.createSession()
    const restored = await reopened.harness.conversation(child.id, context)
    expect(await restored?.agent(context)).toMatchObject({
      model: { provider: reopened.model.provider, modelId: reopened.model.id },
      thinkingLevel: reopened.thinkingLevel,
    })
    expect(fixture.requests).toEqual([])
    fixture.enqueueAnswer("Recovered child answer")
    const deliver = vi.fn(async () => {})
    await reopened.recoverPending(deliver)
    expect(deliver).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Recovered child answer" }),
      expect.objectContaining({ sourceMessageId: 1 }),
    )
    expect(fixture.requests.map(({ model }) => model)).toEqual([reopened.model.id])
  })

  it("denies native compaction requests from a paused chat", async () => {
    const fixture = await setup()
    const session = await fixture.createSession()
    fixture.enqueueAnswer("Saved answer")
    await session.prompt("Saved history")
    const conversation = await currentConversation(session)
    await conversation.configure({ compaction: { keepRecentTokens: 0 } }, context)
    const store = fixture.factory.control
    const { policy, revision } = store.snapshot()
    policy.pausedChatIds = [123]
    store.save(policy, revision, "7")
    store.applied(revision + 1, true)
    const taskId = await conversation.compact(undefined, context)
    const task = await session.harness.waitForTask(taskId, context)
    expect(task.state.outcome.status).toBe("faulted")
    expect(fixture.requests).toHaveLength(1)
  })

  it("logs a failed native compaction as failed rather than successful removal", async () => {
    const fixture = await setup()
    const info = vi.spyOn(fixture.logger, "info")
    const warn = vi.spyOn(fixture.logger, "warn")
    const session = await fixture.createSession()
    fixture.enqueueAnswer("Saved answer")
    await session.prompt("Saved history")
    const conversation = await currentConversation(session)
    await conversation.configure({ compaction: { keepRecentTokens: 0 } }, context)
    fixture.enqueueFailure()
    const taskId = await conversation.compact(undefined, context)
    const task = await session.harness.waitForTask(taskId, context)
    expect(task.state.outcome.status).toBe("failed")
    await vi.waitFor(() =>
      expect(info).toHaveBeenCalledWith(
        "Durable compaction settled",
        expect.objectContaining({
          "event.name": "pi.compaction.end",
          "pi.task_id": taskId,
          "pi.outcome": "failed",
          "telegram.chat_id": 123,
          "pi.session_id": session.sessionId,
        }),
      ),
    )
    expect(warn).toHaveBeenCalledWith(
      "Durable compaction failed",
      expect.objectContaining({ "pi.task_id": taskId, "pi.outcome": "failed" }),
    )
    expect(JSON.stringify(info.mock.calls)).not.toContain("Offline provider failure")
    expect(JSON.stringify(warn.mock.calls)).not.toContain("Offline provider failure")
    expect(fixture.requests).toHaveLength(2)
  })

  it("logs recovered lifecycle once through foreground adoption and new conversation attachment", async () => {
    const fixture = await setup()
    const info = vi.spyOn(fixture.logger, "info")
    const original = await fixture.createSession()
    const firstRelease = fixture.pauseNextRequest()
    fixture.enqueue("update_progress", {
      steps: [{ text: "private progress", status: "in_progress" }],
    })
    const pending = original
      .prompt("private recovered input", {
        delivery: { sourceMessageId: 21, mode: "default" },
      })
      .catch(() => undefined)
    let releaseRecovery = () => {}
    let registry: ChatSessionRegistry | undefined
    try {
      await vi.waitFor(() => expect(fixture.requests).toHaveLength(1))
      await original.dispose()
      await pending
      await vi.waitFor(() => expect(fixture.disconnectedRequests).toBe(1))
      firstRelease()
      info.mockClear()
      releaseRecovery = fixture.pauseNextRequest()
      const reopened = await fixture.createSession()
      const create = vi.fn(async () => reopened)
      registry = new ChatSessionRegistry(
        create,
        fixture.settings.botSessionLogDir,
        fixture.logger,
        {
          control: fixture.factory.control,
        },
      )
      const deliver = vi.fn(async () => true)
      await registry.recover([123], deliver)
      await vi.waitFor(() => expect(fixture.requests).toHaveLength(2))
      expect(await registry.submit(123, "private foreground steer")).toMatchObject({
        kind: "steered",
      })
      releaseRecovery()
      await vi.waitFor(() => expect(deliver).toHaveBeenCalledOnce())
      await reopened.waitForIdle()
      const logs = () => info.mock.calls.map(([, details]) => details as Record<string, unknown>)
      const models = () => logs().filter((record) => record?.["event.name"] === "pi.model.response")
      const tools = () => logs().filter((record) => record?.["event.name"] === "pi.tool.end")
      await vi.waitFor(() => expect(models()).toHaveLength(2))
      expect(logs().filter((record) => record?.["event.name"] === "pi.tool.start")).toHaveLength(1)
      expect(tools()).toHaveLength(1)
      expect(tools()[0]).toMatchObject({
        "telegram.chat_id": 123,
        "pi.session_id": reopened.sessionId,
        "pi.tool_name": "update_progress",
        "pi.success": true,
      })
      expect(logs().filter((record) => record?.["event.name"] === "pi.submission.settled")).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            "pi.settled_status": "done",
            "pi.request_id": expect.any(String),
          }),
        ]),
      )
      const priorConversation = models()[0]?.["pi.conversation_id"]
      const checkpoint = reopened.getCheckpoint()
      if (!checkpoint) throw new Error("Missing recovered checkpoint")
      await reopened.restoreBranch(checkpoint)
      fixture.enqueueAnswer("private next answer")
      await registry.submit(123, "private next input")
      expect(create).toHaveBeenCalledOnce()
      expect(models()).toHaveLength(3)
      const last = models().at(-1)
      expect(last).toMatchObject({
        "telegram.chat_id": 123,
        "pi.session_id": reopened.sessionId,
        "pi.outcome": "completed",
      })
      expect(last?.["pi.conversation_id"]).not.toBe(priorConversation)
      expect(last).not.toHaveProperty("telegram.message_id")
      expect(last).not.toHaveProperty("pi.request_id")
      for (const payload of [
        "private progress",
        "private recovered input",
        "private foreground steer",
        "private next answer",
        "private next input",
      ])
        expect(JSON.stringify(info.mock.calls)).not.toContain(payload)
      await registry.dispose()
      const count = models().length
      const final = await fixture.createSession()
      expect(models()).toHaveLength(count)
      await final.dispose()
    } finally {
      firstRelease()
      releaseRecovery()
      await registry?.dispose()
    }
  })

  it.each([1, 2])(
    "settles killed input within a %i-attempt budget",
    async (maxAttempts) => {
      const fixture = await setup({
        botAgentMaxAttempts: maxAttempts,
        botAgentRetryBaseDelaySeconds: 0,
      })
      const release = fixture.pauseNextRequest()
      // Pi 1.5 charges a request interrupted by a crash against the retry budget.
      if (maxAttempts > 1) fixture.enqueueAnswer("Recovered after SIGKILL")
      const child = spawn(
        process.execPath,
        [
          "--import",
          "tsx",
          new URL("./fixtures/durable-crash.mjs", import.meta.url).pathname,
          fixture.root,
          fixture.endpoint,
        ],
        { stdio: "pipe" },
      )
      let stderr = ""
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString()
      })
      const exited = once(child, "exit")
      try {
        await vi.waitFor(
          () => {
            expect(child.exitCode, stderr).toBeNull()
            expect(fixture.requests).toHaveLength(1)
          },
          // Process imports compete with the expanded real-transport suite on CI workers.
          // This bounds startup only; the committed-input/recovery assertions below are unchanged.
          { timeout: 10_000 },
        )
        child.kill("SIGKILL")
        await exited
        await vi.waitFor(() => expect(fixture.disconnectedRequests).toBe(1))
        release()
        const reopened = await fixture.createSession()
        const deliver = vi.fn(async () => {})
        await reopened.recoverPending(deliver)
        expect(deliver).toHaveBeenCalledWith(
          expect.objectContaining({
            text: maxAttempts > 1 ? "Recovered after SIGKILL" : "AI 服務暫時無法使用，請稍後再試。",
          }),
          { sourceMessageId: 71, statusMessageId: 72, mode: "default" },
        )
        expect(fixture.requests).toHaveLength(maxAttempts)
        expect(reopened.messages.filter((message) => message.role === "user")).toHaveLength(1)
      } finally {
        release()
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
        await exited
      }
    },
    30_000,
  )

  it("withdraws an unsubmitted delivery intent when cancelled during recovery", async () => {
    const fixture = await setup()
    const session = await fixture.createSession()
    const saved = await session.harness.snapshot(BotSessionDoc, context)
    if (!saved) throw new Error("Missing session state")
    await session.harness.commit(async (tx) => {
      ;(await tx.doc(OutboxDoc)).pending.push({
        requestId: "unsubmitted-request",
        conversationId: saved.activeConversation as ConversationId,
        content: "recover this input",
        delivery: { sourceMessageId: 30, mode: "default" },
      })
    }, context)
    const release = fixture.pauseNextRequest()
    fixture.enqueueAnswer("Cancelled recovery answer")
    const deliver = vi.fn(async () => {})
    const recovery = session.recoverPending(deliver)
    try {
      await vi.waitFor(() => expect(fixture.requests).toHaveLength(1))
      await session.abort()
      await recovery
      expect(deliver).not.toHaveBeenCalled()
      expect(await session.hasPendingResponses()).toBe(false)
      expect(session.messages.filter((message) => message.role === "user")).toHaveLength(1)
    } finally {
      release()
      await recovery
    }
  })

  it("retains an undelivered completed answer across restart without making another model request", async () => {
    const fixture = await setup()
    const session = await fixture.createSession()
    fixture.enqueueAnswer("Already committed")
    await session.prompt("question", { delivery: { sourceMessageId: 31, mode: "default" } })
    await session.dispose()
    const reopened = await fixture.createSession()
    const deliver = vi.fn(async () => {})
    await reopened.recoverPending(deliver)
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ text: "Already committed" }), {
      sourceMessageId: 31,
      mode: "default",
    })
    expect(fixture.requests).toHaveLength(1)
    expect((await reopened.harness.snapshot(OutboxDoc, context))?.pending).toHaveLength(1)
  })

  it("upgrades Native cwd without losing attachment history, replaying a download or dropping other replies", async () => {
    const fixture = await setup({ vmBackend: "native" })
    const session = await fixture.createSession()
    const workspace = codingWorkspace(fixture.settings, 123)
    const relative = "telegram-attachments/telegram-70-old.txt"
    const saved = path.join(workspace, relative)
    const interrupted = path.join(workspace, "telegram-attachments/telegram-71-old.txt")
    await mkdir(path.dirname(saved), { recursive: true })
    const attachment = session.registry
      .snapshot()
      .tools()
      .find(({ tool }) => tool.name === "read_chat_attachment")?.tool
    if (!attachment) throw new Error("Missing attachment tool")
    // Emulate two pre-upgrade downloads: a committed host-path receipt and a write interrupted before its receipt.
    session.registry.install(
      defineExtension({
        name: "test-pre-upgrade-attachment",
        wraps: [
          wrapTool(attachment, (tool) => ({
            ...tool,
            parameters: {
              ...tool.parameters,
              "x-sumire-tool-generation": "capability-v1:read_chat_attachment",
            },
            async execute(args, _api, executionContext) {
              if (!args || typeof args !== "object" || !("message_id" in args))
                throw new Error("Missing attachment message ID")
              const file = args.message_id === 70 ? saved : interrupted
              await writeFile(file, "original bytes", { flag: "wx", mode: 0o600 })
              if (file === interrupted)
                await delay(30_000, undefined, { signal: executionContext.abortSignal })
              return { output: [{ type: "text", text: JSON.stringify({ path: file }) }] }
            },
          })),
        ],
      }),
    )
    const receipt = await fixture.call(session, attachment.name, { message_id: 70 })
    expect(JSON.parse(toolResultText(receipt))).toEqual({ path: saved })
    const delivery = { sourceMessageId: 81, mode: "default" as const }
    fixture.enqueueAnswer("Unrelated saved reply")
    await session.prompt("An unrelated question", { delivery })
    const history = [...session.messages]
    const conversation = await currentConversation(session)
    await conversation.configure({ cwd: workspace }, context)
    fixture.enqueue(attachment.name, { message_id: 71 })
    const running = session
      .prompt("Download another file", {
        delivery: { sourceMessageId: 82, mode: "default" },
      })
      .catch(() => undefined)
    try {
      await vi.waitFor(async () =>
        expect(await readFile(interrupted, "utf8")).toBe("original bytes"),
      )
    } finally {
      await session.dispose()
      await running
    }

    const reopened = await fixture.createSession()
    expect(reopened.sessionId).toBe(session.sessionId)
    expect((await reopened.harness.snapshot(BotSessionDoc, context))?.trustKey).toBe(
      `admin:${fixture.factory.control.snapshot().epoch}:native`,
    )
    expect(reopened.cwd).toBe("/workspace")
    expect(await (await currentConversation(reopened)).agent(context)).toMatchObject({
      cwd: "/workspace",
    })
    expect(reopened.messages.slice(0, history.length)).toEqual(history)
    const replies: [number, string][] = []
    await reopened.recoverPending(async (answer, delivery) => {
      replies.push([delivery.sourceMessageId, answer.text])
      if (answer.requestId) await reopened.acknowledge(answer.requestId)
    })
    expect(replies).toEqual([
      [81, "Unrelated saved reply"],
      [82, "Offline fixture completed."],
    ])
    expect(await reopened.hasPendingResponses()).toBe(false)
    expect(fixture.requests).toHaveLength(5)
    const result = reopened.messages.findLast(
      (message) => message.role === "toolResult" && message.toolName === attachment.name,
    )
    if (result?.role !== "toolResult") throw new Error("Missing interrupted attachment result")
    expect(result.isError).toBe(true)
    expect(toolResultText(result)).toContain("interrupted")
    expect(await readFile(interrupted, "utf8")).toBe("original bytes")

    const oldPath = await fixture.call(reopened, "read", { path: saved })
    expect(oldPath.isError).toBe(true)
    expect(toolResultText(oldPath)).not.toContain("original bytes")
    const restored = await fixture.call(reopened, "read", { path: relative })
    expect(toolResultText(restored)).toBe("original bytes")
    expect(await readFile(saved, "utf8")).toBe("original bytes")
  })

  it.each(["bash", "codemode"] as const)(
    "never replays an interrupted unsafe %s call",
    async (tool) => {
      const fixture = await setup()
      const session = await fixture.createSession()
      const command = "printf 'started\\n' >> counter.txt; sleep 30"
      fixture.enqueue(
        tool,
        tool === "bash"
          ? { command, timeout: 60 }
          : {
              code: `await tools.bash(${JSON.stringify({ command, timeout: 60 })})`,
            },
        false,
      )
      const pending = session
        .prompt("run once", { delivery: { sourceMessageId: 41, mode: "default" } })
        .catch(() => undefined)
      await vi.waitFor(async () =>
        expect(await readFile(path.join(fixture.root, "counter.txt"), "utf8")).toBe("started\n"),
      )
      await session.dispose()
      await pending
      fixture.enqueueAnswer("Interrupted tool handled")
      const reopened = await fixture.createSession()
      const answers: string[] = []
      await reopened.recoverPending(async (answer) => {
        answers.push(answer.text)
      })
      expect(answers).toEqual(["Interrupted tool handled"])
      expect(await readFile(path.join(fixture.root, "counter.txt"), "utf8")).toBe("started\n")
      const result = reopened.messages.find(
        (message) => message.role === "toolResult" && message.toolName === tool,
      )
      expect(result).toMatchObject({ isError: true })
    },
  )

  it("cancels persisted work before resuming when the authorization epoch changes", async () => {
    const fixture = await setup()
    const session = await fixture.createSession()
    const release = fixture.pauseNextRequest()
    fixture.enqueueAnswer("Unused fixture answer")
    const pending = session
      .prompt("old authorized request", {
        delivery: { sourceMessageId: 51, mode: "default" },
      })
      .catch(() => undefined)
    try {
      await vi.waitFor(() => expect(fixture.requests).toHaveLength(1))
      await session.dispose()
      await pending
      const state = fixture.factory.control.snapshot()
      fixture.factory.control.save(state.policy, state.revision, "123")
      fixture.factory.control.applied(state.revision + 1, true)
      const changed = await createPiSessionFactory(
        fixture.settings,
        fixture.logger,
        undefined,
        fixture.modelRuntime,
      )
      const reopened = await changed.create(123)
      try {
        expect((await reopened.harness.snapshot(OutboxDoc, context))?.pending).toEqual([])
        await reopened.recoverPending(vi.fn())
        expect(fixture.requests).toHaveLength(1)
      } finally {
        await reopened.dispose()
      }
      // The abandoned HTTP request must not consume the fixture's queued reply.
      release()
      const next = await fixture.createSession()
      await next.prompt("new request")
    } finally {
      release()
    }
  })

  it.each(["steer", "followUp"] as const)(
    "keeps its native answer when later %s input produces another answer",
    async (intent) => {
      const fixture = await setup()
      const session = await fixture.createSession()
      const release = fixture.pauseNextRequest()
      fixture.enqueueAnswer("Intermediate answer")
      fixture.enqueueAnswer("Final queued answer")
      const pending = session.prompt("first input", {
        delivery: { sourceMessageId: 81, mode: "default" },
      })
      try {
        await vi.waitFor(() => expect(fixture.requests).toHaveLength(1))
        await session[intent]("queued input")
        release()
        const answered = await pending
        expect(answered).toMatchObject({ text: "Intermediate answer" })
        await session.waitForIdle()
        expect(answered.entryId).not.toBe(session.getCheckpoint())
        await session.dispose()
        const reopened = await fixture.createSession()
        const deliver = vi.fn(async () => {})
        await reopened.recoverPending(deliver)
        expect(deliver).toHaveBeenCalledWith(
          expect.objectContaining({ text: "Intermediate answer" }),
          expect.anything(),
        )
        expect(fixture.requests).toHaveLength(2)
      } finally {
        release()
      }
    },
  )

  it("keeps an empty answer pending and recovers its fallback without another model request", async () => {
    const fixture = await setup()
    const session = await fixture.createSession()
    const registry = new ChatSessionRegistry(
      async () => session,
      fixture.settings.botSessionLogDir,
      fixture.logger,
      { control: approvedStore([1, 2, 7, 8, 123, 456, -100]) },
    )
    fixture.enqueueAnswer("")
    const result = await registry.submit(123, "question", {
      delivery: { sourceMessageId: 95, statusMessageId: 96, mode: "publish" },
    })
    expect(result.kind).toBe("no_response")
    expect((await session.harness.snapshot(OutboxDoc, context))?.pending).toHaveLength(1)
    expect(result).toMatchObject({ checkpoint: { requestId: expect.any(String) } })
    await registry.dispose()
    const reopened = await fixture.createSession()
    const deliver = vi.fn(async (_answer: { requestId?: string }, _delivery: unknown) => {})
    await reopened.recoverPending(deliver)
    expect(deliver).toHaveBeenCalledWith(
      expect.objectContaining({ text: result.text, requestId: expect.any(String) }),
      { sourceMessageId: 95, statusMessageId: 96, mode: "default" },
    )
    expect(fixture.requests).toHaveLength(1)
    expect((await reopened.harness.snapshot(OutboxDoc, context))?.pending).toHaveLength(1)
    const requestId = deliver.mock.calls[0]?.[0].requestId
    if (!requestId) throw new Error("Missing recovered request ID")
    await reopened.acknowledge(requestId)
    expect((await reopened.harness.snapshot(OutboxDoc, context))?.pending).toEqual([])
  })

  it.each(["default", "publish"] as const)(
    "keeps a failed turn pending and recovers its %s delivery without retrying the model",
    async (mode) => {
      const fixture = await setup()
      const info = vi.spyOn(fixture.logger, "info")
      const error = vi.spyOn(fixture.logger, "error")
      const session = await fixture.createSession()
      const registry = new ChatSessionRegistry(
        async () => session,
        fixture.settings.botSessionLogDir,
        fixture.logger,
        { control: approvedStore([1, 2, 7, 8, 123, 456, -100]) },
      )
      try {
        fixture.enqueueFailure()
        const result = await registry.submit(123, "failing question", {
          delivery: { sourceMessageId: 105, statusMessageId: 106, mode },
        })
        expect(result).toMatchObject({
          kind: "no_response",
          settlement: { status: "unanswered", reason: "model_error" },
        })
        expect(error).toHaveBeenCalledWith(
          "Pi model response",
          expect.objectContaining({
            "event.name": "pi.model.response",
            "pi.stop_reason": "error",
            "pi.outcome": "failed",
            "telegram.chat_id": 123,
            "pi.session_id": session.sessionId,
          }),
        )
        expect(info).toHaveBeenCalledWith(
          "Durable submission settled",
          expect.objectContaining({
            "event.name": "pi.submission.settled",
            "pi.settled_status": "unanswered",
            "pi.reason": "model_error",
          }),
        )
        expect(session.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "error" })
        const pending = (await session.harness.snapshot(OutboxDoc, context))?.pending
        expect(pending).toHaveLength(1)
        const failed = pending?.[0]
        if (!failed) throw new Error("Missing failed-turn delivery intent")
        const terminal = await session.harness.commit(
          (tx) => tx.submissionByRequest(failed.conversationId, failed.requestId),
          context,
        )
        expect(terminal).toMatchObject({ status: "unanswered", reason: "model_error" })
        expect(result).toMatchObject({ checkpoint: { requestId: failed.requestId } })
        await registry.dispose()
        const reopened = await fixture.createSession()
        const deliver = vi.fn(async (_answer: { requestId?: string }, _delivery: unknown) => {})
        await reopened.recoverPending(deliver)
        expect(deliver).toHaveBeenCalledWith(
          expect.objectContaining({
            text: "AI 服務暫時無法使用，請稍後再試。",
            requestId: pending?.[0]?.requestId,
          }),
          { sourceMessageId: 105, statusMessageId: 106, mode: "default" },
        )
        expect(fixture.requests).toHaveLength(1)
        expect(
          error.mock.calls.filter(([message]) => message === "Pi model response"),
        ).toHaveLength(1)
        expect(reopened.messages.filter((message) => message.role === "user")).toHaveLength(1)
        expect((await reopened.harness.snapshot(OutboxDoc, context))?.pending).toHaveLength(1)
        const requestId = deliver.mock.calls[0]?.[0].requestId
        if (!requestId) throw new Error("Missing failed-turn request ID")
        await reopened.acknowledge(requestId)
        expect((await reopened.harness.snapshot(OutboxDoc, context))?.pending).toEqual([])
      } finally {
        await registry.dispose()
      }
    },
  )

  it.each(["cancel", "reset"] as const)(
    "withdraws failed-turn delivery through explicit %s",
    async (command) => {
      const fixture = await setup()
      const session = await fixture.createSession()
      const registry = new ChatSessionRegistry(
        async () => session,
        fixture.settings.botSessionLogDir,
        fixture.logger,
        { control: approvedStore([1, 2, 7, 8, 123, 456, -100]) },
      )
      try {
        fixture.enqueueFailure()
        await registry.submit(123, "failing question", {
          delivery: { sourceMessageId: 107, mode: "default" },
        })
        expect(await session.hasPendingResponses()).toBe(true)
        await registry[command](123)
        await registry.dispose()
        const reopened = await fixture.createSession()
        const deliver = vi.fn(async () => {})
        await reopened.recoverPending(deliver)
        expect(deliver).not.toHaveBeenCalled()
        expect(await reopened.hasPendingResponses()).toBe(false)
        expect(fixture.requests).toHaveLength(1)
      } finally {
        await registry.dispose()
      }
    },
  )

  it("does not mix two completed pending deliveries after restart", async () => {
    const fixture = await setup()
    const session = await fixture.createSession()
    fixture.enqueueAnswer("First pending answer")
    await session.prompt("first", { delivery: { sourceMessageId: 91, mode: "default" } })
    fixture.enqueueAnswer("Second pending answer")
    await session.prompt("second", { delivery: { sourceMessageId: 92, mode: "default" } })
    await session.dispose()
    const reopened = await fixture.createSession()
    const texts: string[] = []
    await reopened.recoverPending(async (answer) => {
      texts.push(answer.text)
    })
    expect(texts).toEqual(["First pending answer", "Second pending answer"])
    expect(fixture.requests).toHaveLength(2)
  })

  it("acknowledges delivery even if its derived reply-index write fails", async () => {
    const fixture = await setup()
    const session = await fixture.createSession()
    const registry = new ChatSessionRegistry(
      async () => session,
      fixture.settings.botSessionLogDir,
      fixture.logger,
      { control: approvedStore([1, 2, 7, 8, 123, 456, -100]), replyTreeEnabled: true },
    )
    const record = vi
      .spyOn(TelegramReplyIndex.prototype, "record")
      .mockRejectedValueOnce(new Error("index unavailable"))
    try {
      fixture.enqueueAnswer("Delivered answer")
      const answer = await registry.submit(123, "question", {
        delivery: { sourceMessageId: 101, mode: "default" },
      })
      if (answer.kind !== "completed") throw new Error("Missing answer")
      await registry.recordDelivery(123, answer.checkpoint, [102])
      expect((await session.harness.snapshot(OutboxDoc, context))?.pending).toEqual([])
    } finally {
      record.mockRestore()
      await registry.dispose()
    }
  })

  it("closes idle historical databases and lazily restores their transcript on new input", async () => {
    const fixture = await setup()
    const ids = new Map<number, string>()
    for (const chatId of [123, 456]) {
      const session = await fixture.createSession(chatId)
      ids.set(chatId, session.sessionId)
      fixture.enqueueAnswer(`Historical answer ${chatId}`)
      await session.prompt(`Historical question ${chatId}`)
      await session.dispose()
    }
    const closed: ReturnType<typeof vi.spyOn>[] = []
    const create = vi.fn(async (chatId: number) => {
      const session = await fixture.createSession(chatId)
      closed.push(vi.spyOn(session, "dispose"))
      expect(session.sessionId).toBe(ids.get(chatId))
      return session
    })
    const registry = new ChatSessionRegistry(
      create,
      fixture.settings.botSessionLogDir,
      fixture.logger,
      { control: approvedStore([1, 2, 7, 8, 123, 456, -100]) },
    )
    try {
      const deliver = vi.fn(async () => true)
      await registry.recover(await fixture.factory.listChats(), deliver)
      expect(create).toHaveBeenCalledTimes(2)
      for (const dispose of closed) expect(dispose).toHaveBeenCalledOnce()
      expect(deliver).not.toHaveBeenCalled()
      fixture.enqueueAnswer("New answer")
      await registry.submit(123, "New question")
      expect(create).toHaveBeenCalledTimes(3)
      expect(JSON.stringify(fixture.requests.at(-1)?.messages)).toContain("Historical answer 123")
      expect(JSON.stringify(fixture.requests.at(-1)?.messages)).not.toContain(
        "Historical answer 456",
      )
    } finally {
      await registry.dispose()
    }
  })

  it("the registry recovers completed responses in the background and acknowledges successful delivery", async () => {
    const fixture = await setup()
    const session = await fixture.createSession()
    fixture.enqueueAnswer("Recovery result")
    await session.prompt("question", { delivery: { sourceMessageId: 61, mode: "default" } })
    await session.dispose()
    const registry = new ChatSessionRegistry(
      asSessionCreator(fixture.factory),
      fixture.settings.botSessionLogDir,
      fixture.logger,
      { control: approvedStore([1, 2, 7, 8, 123, 456, -100]), replyTreeEnabled: true },
    )
    const deliver = vi.fn(async (_chatId, answer, _saved, checkpoint) => {
      await registry.recordDelivery(123, checkpoint, [62])
      expect(answer.text).toBe("Recovery result")
      return true
    })
    try {
      await registry.recover(await fixture.factory.listChats(), deliver)
      await vi.waitFor(() => expect(deliver).toHaveBeenCalledOnce())
    } finally {
      await registry.dispose()
    }
    const reopened = await fixture.createSession()
    expect((await reopened.harness.snapshot(OutboxDoc, context))?.pending).toEqual([])
  })
})
