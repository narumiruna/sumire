import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { AgentSessionEvent, AgentSessionEventListener } from "@earendil-works/pi-coding-agent"
import { describe, expect, it, vi } from "vitest"
import { AdminError } from "../src/admin/error.js"
import { createRemoteSession, type SessionPost } from "../src/agent/bridge/session-node.js"
import { createSessionHandler } from "../src/agent/bridge/session-worker.js"
import { ChatSessionRegistry, type SessionHandle } from "../src/agent/session-registry.js"
import { approvedStore } from "./helpers/admin-store.js"

const delivery = { sourceMessageId: 14, statusMessageId: 15, mode: "default" as const }
const answer = { text: "已完成", entryId: "1:4", inputEntryId: "1:3", requestId: "outbox" }
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { resolve, promise }
}

function fixture(conversationId = 1) {
  const listeners = new Set<AgentSessionEventListener>()
  const owner = {
    sessionId: "session",
    conversationId,
    isStreaming: false,
    isIdle: true,
    listeners,
    emit(event: AgentSessionEvent) {
      for (const listener of listeners) listener(event)
    },
    subscribe(listener: AgentSessionEventListener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getCheckpoint: vi.fn<SessionHandle["getCheckpoint"]>(() => null),
    recentPassiveContext: vi.fn(() => ["recent"]),
    hasCheckpoint: vi.fn(async () => true),
    restoreBranch: vi.fn<SessionHandle["restoreBranch"]>(async () => {}),
    prompt: vi.fn<SessionHandle["prompt"]>(async (_text, options) => {
      await options?.waitForTurn?.()
      options?.onAccepted?.()
      return answer
    }),
    steer: vi.fn<SessionHandle["steer"]>(async () => "queued"),
    followUp: vi.fn<SessionHandle["followUp"]>(async () => "queued"),
    waitForIdle: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
    dispose: vi.fn(async () => {}),
    recoverPending: vi.fn<SessionHandle["recoverPending"]>(async () => {}),
    acknowledge: vi.fn<SessionHandle["acknowledge"]>(async () => {}),
    hasPendingResponses: vi.fn(async () => false),
    appendPassiveContext: vi.fn<SessionHandle["appendPassiveContext"]>(async () => {}),
  }
  return owner satisfies SessionHandle
}

function bridge(owner: SessionHandle) {
  let handler = createSessionHandler(owner)
  const post: SessionPost = (op, data, signal) =>
    handler(op, JSON.parse(JSON.stringify(data)), signal ?? new AbortController().signal)
  return {
    post,
    replace(next: SessionHandle) {
      handler = createSessionHandler(next)
    },
  }
}

describe("workerd session bridge", () => {
  it("keeps a second private turn behind its persisted gate, without duplicating progress", async () => {
    const owner = fixture()
    const firstAccepted = deferred()
    const finishFirst = deferred()
    const savedSecond = deferred()
    const secondAccepted = vi.fn()
    const firstProgress = vi.fn()
    const secondProgress = vi.fn()
    const activity = vi.fn()
    owner.prompt.mockImplementation(async (text, options) => {
      if (options?.waitForTurn) {
        savedSecond.resolve()
        await options.waitForTurn()
      }
      options?.onAccepted?.()
      if (text === "first") await finishFirst.promise
      owner.emit({ type: "turn_start" })
      owner.emit({
        type: "tool_execution_end",
        toolCallId: "id",
        toolName: "update_progress",
        isError: false,
        result: { details: { version: 2, steps: [{ text, status: "completed" }] } },
      })
      return { ...answer, text }
    })
    const root = await mkdtemp(path.join(tmpdir(), "sumire-workerd-session-"))
    const registry = new ChatSessionRegistry(
      () => createRemoteSession(bridge(owner).post),
      root,
      logger,
      { control: approvedStore([7]) },
    )
    try {
      const first = registry.submit(7, "first", {
        delivery,
        onAccepted: firstAccepted.resolve,
        onProgress: firstProgress,
        onActivity: activity,
      })
      await firstAccepted.promise
      const second = registry.submit(7, "second", {
        delivery: { ...delivery, sourceMessageId: 18 },
        intent: "newTurn",
        onAccepted: secondAccepted,
        onProgress: secondProgress,
      })
      await savedSecond.promise
      expect(secondAccepted).not.toHaveBeenCalled()
      finishFirst.resolve()
      expect(await first).toMatchObject({
        kind: "completed",
        text: "first",
        checkpoint: { requestId: "outbox", entryId: "1:4" },
      })
      expect(await second).toMatchObject({ kind: "completed", text: "second" })
      expect(secondAccepted).toHaveBeenCalledOnce()
      expect(firstProgress.mock.calls).toEqual([[[{ text: "first", status: "completed" }]]])
      expect(secondProgress.mock.calls).toEqual([[[{ text: "second", status: "completed" }]]])
      expect(activity).toHaveBeenCalledExactlyOnceWith("model", undefined)
      expect(owner.listeners.size).toBe(0)
    } finally {
      await registry.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each(["prompt", "steerPending"] as const)(
    "keeps %s connected when the input image exceeds the event frame limit",
    async (method) => {
      const owner = fixture()
      const image = {
        type: "image" as const,
        mimeType: "image/jpeg",
        data: Buffer.alloc(8_000_000).toString("base64"),
      }
      const observe = vi.fn()
      const message = { role: "user" as const, content: [image], timestamp: 1 }
      const steerPending: NonNullable<SessionHandle["steerPending"]> = async (
        _id,
        _text,
        _delivery,
        options,
      ) => {
        expect(options.images).toEqual([image])
        options.onEvent?.({ type: "message_end", message })
        options.onEvent?.({ type: "turn_start" })
        return answer
      }
      owner.prompt.mockImplementation(async (_text, options) => {
        expect(options?.images).toEqual([image])
        owner.emit({ type: "message_end", message })
        owner.emit({ type: "turn_start" })
        return answer
      })
      const remote = await createRemoteSession(bridge({ ...owner, steerPending }).post)
      const images = [image]
      remote.subscribe(observe)
      const result =
        method === "prompt"
          ? remote.prompt("photo", { images, delivery })
          : remote.steerPending?.(15, "correction", delivery, { images, onEvent: observe })
      await expect(result).resolves.toEqual(answer)
      expect(observe).toHaveBeenCalledExactlyOnceWith({ type: "turn_start" })
      expect(owner.abort).not.toHaveBeenCalled()
    },
  )

  it("keeps tool activity without echoing tool arguments or image results", async () => {
    const owner = fixture()
    const remote = await createRemoteSession(bridge(owner).post)
    const observe = vi.fn()
    remote.subscribe(observe)
    const tool = { toolCallId: "read", toolName: "read_image" }
    owner.prompt.mockImplementation(async () => {
      owner.emit({ type: "tool_execution_start", ...tool, args: { id: "attachment" } })
      owner.emit({
        type: "tool_execution_end",
        ...tool,
        isError: false,
        result: { content: [{ type: "image", mimeType: "image/png", data: "YQ==" }] },
      })
      return answer
    })
    await expect(remote.prompt("read")).resolves.toEqual(answer)
    expect(observe.mock.calls).toEqual([
      [{ type: "tool_execution_start", ...tool }],
      [{ type: "tool_execution_end", ...tool, isError: false }],
    ])
  })

  it("propagates failed app gates and allows concurrent recovery deliveries with reentrant acknowledgements", async () => {
    const owner = fixture()
    const post = vi.fn(bridge(owner).post)
    const session = await createRemoteSession(post)
    const accepted = vi.fn()
    const gateError = new DOMException("stale", "AbortError")
    await expect(
      session.prompt("blocked", {
        delivery,
        onAccepted: accepted,
        waitForTurn: async () => {
          throw gateError
        },
      }),
    ).rejects.toBe(gateError)
    expect(accepted).not.toHaveBeenCalled()
    const both = deferred()
    const first = deferred()
    owner.recoverPending.mockImplementation(async (deliver) => {
      await Promise.all([
        deliver(answer, delivery),
        deliver({ text: "other", requestId: "peer" }, delivery),
      ])
    })
    const recovery = session.recoverPending(async (actual, route) => {
      expect(route).toEqual(delivery)
      if (actual.requestId === "outbox") await first.promise
      await session.acknowledge(actual.requestId ?? "", 16, 17)
      if (actual.requestId === "peer") both.resolve()
    })
    await both.promise
    expect(session.isStreaming).toBe(true)
    expect(owner.acknowledge).toHaveBeenCalledExactlyOnceWith("peer", 16, 17)
    first.resolve()
    await recovery
    expect(owner.acknowledge).toHaveBeenLastCalledWith("outbox", 16, 17)
    expect(session.isIdle).toBe(true)
    const denied = new Error("delivery failed")
    await expect(
      session.recoverPending(async () => {
        throw denied
      }),
    ).rejects.toBe(denied)
    const callback = post.mock.calls.find(([op]) => op === "session.callback")
    expect((await post("session.callback", callback?.[1])).status).toBe(409)
  })

  it("keeps branch identities and scoped steer events through owner eviction, but rejects a replaced session", async () => {
    const owner = fixture()
    const child = fixture(2)
    const createConversation = vi.fn(async () => child)
    const { post, replace } = bridge({ ...owner, createConversation })
    const remote = await createRemoteSession(post)
    const branch = await remote.createConversation?.("1:4", "reply")
    expect(createConversation).toHaveBeenCalledWith("1:4", "reply")
    if (!branch) throw new Error("Missing child")
    const receive = vi.fn()
    branch.subscribe(receive)
    const main = vi.fn()
    remote.subscribe(main)
    const resumeConversation = vi.fn(async () => child)
    const steerPending = vi.fn<NonNullable<SessionHandle["steerPending"]>>(
      async (_id, _text, _delivery, options) => {
        options.onAccepted?.()
        options.onEvent?.({ type: "turn_start" })
        return answer
      },
    )
    const replacement = { ...owner, resumeConversation, steerPending }
    replace(replacement)
    child.prompt.mockImplementation(async () => {
      child.emit({ type: "agent_start" })
      child.getCheckpoint.mockReturnValue("2:8")
      return { ...answer, entryId: "2:8" }
    })
    const result = branch.prompt("branch", {
      delivery,
      images: [{ type: "image", mimeType: "image/png", data: "YQ==" }],
    })
    expect(remote.isMainStreaming).toBe(false)
    expect(remote.isStreaming).toBe(true)
    expect(await result).toMatchObject({ entryId: "2:8" })
    expect(branch.getCheckpoint()).toBe("2:8")
    expect(remote.getCheckpoint()).toBeNull()
    expect(receive).toHaveBeenCalledExactlyOnceWith({ type: "agent_start" })
    expect(main).not.toHaveBeenCalled()
    expect(resumeConversation).toHaveBeenCalledExactlyOnceWith(2)
    const correction = vi.fn()
    await remote.steerPending?.(15, "correction", delivery, { onEvent: correction })
    expect(correction).toHaveBeenCalledExactlyOnceWith({ type: "turn_start" })
    expect(receive).toHaveBeenCalledOnce()
    replacement.restoreBranch.mockImplementation(async () => {
      replacement.conversationId = 3
      replacement.getCheckpoint.mockReturnValue("3:9")
    })
    await remote.restoreBranch("1:4")
    expect(remote.conversationId).toBe(3)
    expect(remote.getCheckpoint()).toBe("3:9")
    expect(remote.recentPassiveContext()).toEqual(["recent"])
    replace({ ...fixture(), sessionId: "different" })
    await expect(remote.prompt("stale")).rejects.toThrow("409")
  })

  it("returns passive writes on enqueue, then delivers a late checkpoint before releasing the pending alias", async () => {
    const owner = fixture()
    const session = await createRemoteSession(bridge(owner).post)
    const settled = deferred()
    const order: string[] = []
    await session.appendPassiveContext(
      "passive",
      async (entry) => {
        await Promise.resolve()
        order.push(entry)
      },
      22,
      () => {
        order.push("settled")
        settled.resolve()
      },
    )
    expect(order).toEqual([])
    const [, entry, messageId, finish] = owner.appendPassiveContext.mock.calls[0] ?? []
    expect(messageId).toBe(22)
    await entry?.("1:7")
    finish?.()
    await settled.promise
    expect(order).toEqual(["1:7", "settled"])
  })

  it("detaches on truncation without abort or replay; explicit cancellation invalidates outstanding gates and old events", async () => {
    const owner = fixture()
    const { post } = bridge(owner)
    const stopping = deferred()
    owner.prompt.mockImplementationOnce(async () => {
      await stopping.promise
      return answer
    })
    const broken = await createRemoteSession(async (op, data, signal) => {
      const response = await post(op, data, signal)
      if (op !== "session.call") return response
      await response.body?.cancel()
      return new Response('{"type":"done"')
    })
    await expect(broken.prompt("lost")).rejects.toThrow("Truncated")
    expect(owner.listeners.size).toBe(0)
    expect(owner.prompt).toHaveBeenCalledOnce()
    expect(owner.abort).not.toHaveBeenCalled()
    stopping.resolve()
    const waiting = deferred()
    const stale = deferred()
    const accepted = vi.fn()
    const session = await createRemoteSession(post)
    const late = session.prompt("waiting", {
      delivery,
      onAccepted: accepted,
      waitForTurn: () => {
        waiting.resolve()
        return stale.promise
      },
    })
    const failed = expect(late).rejects.toMatchObject({ name: "AbortError" })
    await waiting.promise
    await session.abort()
    await failed
    stale.resolve()
    expect(owner.abort).toHaveBeenCalledOnce()
    expect(accepted).not.toHaveBeenCalled()
    await expect(session.prompt("fresh")).resolves.toEqual(answer)
    await session.dispose()
    expect(owner.dispose).toHaveBeenCalledOnce()
    await expect(session.prompt("after close")).rejects.toMatchObject({ name: "AbortError" })
  })

  it("does not roll back routing state when earlier calls arrive after a later response", async () => {
    const owner = fixture()
    const { post } = bridge(owner)
    const captured = deferred()
    const release = deferred()
    let hold = true
    const session = await createRemoteSession(async (op, data, signal) => {
      const response = await post(op, data, signal)
      if (op !== "session.call" || !hold) return response
      hold = false
      const frame = await response.text()
      captured.resolve()
      await release.promise
      return new Response(frame)
    })
    const old = session.hasCheckpoint("1:1")
    await captured.promise
    owner.getCheckpoint.mockReturnValue("1:2")
    await session.refreshState?.()
    release.resolve()
    expect(await old).toBe(true)
    expect(session.getCheckpoint()).toBe("1:2")
  })

  it("releases blocked app callbacks on host replacement without cancelling admitted work", async () => {
    const owner = fixture()
    const handler = createSessionHandler(owner)
    const session = await createRemoteSession((op, data, signal) =>
      handler(op, data, signal ?? new AbortController().signal),
    )
    const waiting = deferred()
    const release = deferred()
    const result = session.prompt("saved", {
      delivery,
      waitForTurn: () => {
        waiting.resolve()
        return release.promise
      },
    })
    const failed = expect(result).rejects.toMatchObject({ name: "AbortError" })
    await waiting.promise
    await handler.detach()
    await failed
    expect(owner.abort).not.toHaveBeenCalled()
    release.resolve()
    await expect(session.prompt("stale")).rejects.toThrow("409")
  })

  it("transports bounded image components and WebUI inspection status/cancellation", async () => {
    const image = Buffer.alloc(256 * 1024 + 3, 0xfe)
    const recordResponseComponent = vi.fn(async () => {})
    const inspectDurable = vi.fn<NonNullable<SessionHandle["inspectDurable"]>>()
    const session = await createRemoteSession(
      bridge({
        ...fixture(),
        recordResponseComponent,
        readResponseImage: async () => image,
        inspectDurable,
      }).post,
    )
    expect((await session.readResponseImage?.("outbox", "image"))?.equals(image)).toBe(true)
    await session.recordResponseComponent?.("outbox", "image", 16)
    expect(recordResponseComponent).toHaveBeenCalledExactlyOnceWith("outbox", "image", 16)
    const query = { view: "history" as const, conversationId: 1, limit: 25 }
    const controller = new AbortController()
    inspectDurable.mockRejectedValueOnce(new AdminError(400, "Invalid cursor"))
    await expect(session.inspectDurable?.(query, controller.signal)).rejects.toMatchObject({
      status: 400,
    })
    const nativeRead = deferred()
    inspectDurable.mockImplementationOnce(async () => {
      await nativeRead.promise
      throw new Error("cancelled")
    })
    const inspection = session.inspectDurable?.(query, controller.signal)
    controller.abort()
    await expect(inspection).rejects.toMatchObject({ name: "AbortError" })
    expect(inspectDurable.mock.calls.at(-1)?.[1].aborted).toBe(true)
    await expect(
      session.inspectDurable?.(query, new AbortController().signal),
    ).rejects.toMatchObject({ status: 409 })
    expect(inspectDurable).toHaveBeenCalledTimes(2)
    nativeRead.resolve()
    await session.dispose()
  })

  it("rejects unknown methods, extra data and stale calls before dispatch", async () => {
    const owner = fixture()
    const { post } = bridge(owner)
    const { state } = (await (await post("session.open", {})).json()) as {
      state: { instance: string; epoch: number; sessionId: string }
    }
    const { instance, epoch, sessionId } = state
    const send = (call: unknown) =>
      post("session.call", { instance, epoch, sessionId, conversationId: 1, call })
    expect((await send({ method: "constructor" })).status).toBe(400)
    expect(
      (await send({ method: "prompt", text: "untrusted", waitForTurn: false, onAccepted: "run" }))
        .status,
    ).toBe(400)
    await (await send({ method: "abort" })).text()
    expect((await send({ method: "prompt", text: "stale", waitForTurn: false })).status).toBe(409)
    expect(owner.prompt).not.toHaveBeenCalled()
  })

  it("resets remote storage even without a loaded owner and keeps local metadata if reset fails", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "sumire-workerd-reset-"))
    const create = vi.fn(async () => fixture())
    const resetStorage = vi.fn(async () => {}).mockRejectedValueOnce(new Error("offline"))
    const registry = new ChatSessionRegistry(create, root, logger, {
      control: approvedStore([7]),
      resetStorage,
    })
    try {
      const directory = path.join(root, "7", "durable")
      const marker = path.join(directory, "agent-state.json")
      await mkdir(directory, { recursive: true })
      await writeFile(marker, "synthetic")
      await expect(registry.reset(7)).rejects.toThrow("offline")
      expect(await readFile(marker, "utf8")).toBe("synthetic")
      await registry.reset(7)
      await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" })
      expect(resetStorage.mock.calls).toEqual([[7], [7]])
      expect(create).not.toHaveBeenCalled()
    } finally {
      await registry.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })
})
