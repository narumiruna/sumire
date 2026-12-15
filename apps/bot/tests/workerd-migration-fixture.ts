import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import { createModels } from "@earendil-works/pi-ai/models"
import {
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  ToolTask,
} from "@earendil-works/pi-durable"
import { CodemodeStoreDoc } from "@earendil-works/pi-durable/codemode"
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node"
import { Type } from "typebox"
import { BotSessionDoc, OutboxDoc } from "../src/agent/durable/state.js"

export async function createSource(
  file: string,
  payload: string | { image: string } = "中文🌸".repeat(50000),
) {
  const registry = createRegistry()
  let effects = 0
  registry.install(
    defineExtension({
      name: "migration-fixture",
      tools: [
        defineTool({
          name: "receipt",
          description: "Record one offline effect",
          parameters: Type.Object({}),
          async execute() {
            effects++
            return { output: [{ type: "text", text: "receipt-1" }] }
          },
        }),
      ],
    }),
  )
  const storage = await openNodeSqliteStorage(file)
  const harness = await Harness.open(storage, { models: createModels(), registry }, context)
  try {
    const root = await harness.root(context)
    const checkpoint = await root.commit(async (tx) => {
      const session = await tx.doc(BotSessionDoc)
      session.trustKey = "admin:7"
      const store = await tx.doc(CodemodeStoreDoc, root.id)
      store.values = { nested: { done: true } }
      if (typeof payload === "string")
        return tx.appendEntry(root.id, { kind: "fixture.checkpoint", data: payload })
      return tx.appendEntry(root.id, {
        kind: "pi.user",
        model: [
          {
            role: "user",
            timestamp: 123,
            content: [{ type: "image", mimeType: "image/png", data: payload.image }],
          },
        ],
      })
    }, context)
    const branch = await root.fork(checkpoint.id, { ownership: { kind: "ownerless" } }, context)
    const task = await branch.commit(async (tx) => {
      const assistant = await tx.appendEntry(branch.id, {
        kind: "pi.assistant",
        model: [
          {
            role: "assistant",
            content: [{ type: "toolCall", id: "call-1", name: "receipt", arguments: {} }],
            api: "openai-completions",
            provider: "fixture",
            model: "offline",
            usage: {
              input: 2,
              output: 3,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 5,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "toolUse",
            timestamp: 123,
          },
        ],
      })
      return tx.createTask(
        ToolTask,
        { kind: "model", assistant: assistant.id, callId: "call-1" },
        { ownership: { kind: "conversation" } },
      )
    }, context)
    await harness.waitForTask(task, context)
    if (effects !== 1) throw new Error("Offline tool was not executed once")
    const submission = await branch.commit(async (tx) => {
      const session = await tx.doc(BotSessionDoc)
      session.activeConversation = branch.id
      const requestId = "509999b3-5f71-4803-a331-049119540b60"
      const outbox = await tx.doc(OutboxDoc)
      outbox.pending.push({
        requestId,
        conversationId: branch.id,
        content: "delayed",
        delivery: { sourceMessageId: 11, statusMessageId: 12, mode: "publish" },
        textMessageIds: [13],
      })
      outbox.mediaReceipts.push({ requestId, id: "photo-1", messageId: 14 })
      return tx.createSubmission({
        conversationId: branch.id,
        requestId,
        type: "input",
        status: "queued",
      })
    }, context)
    return {
      checkpoint: checkpoint.id,
      task: await storage.task(task, context),
      submission,
      branch: branch.id,
      entries: await branch.entries({ order: "ascending" }, 100, undefined, context),
      session: await harness.snapshot(BotSessionDoc, context),
      outbox: await harness.snapshot(OutboxDoc, context),
      store: await harness.snapshot(CodemodeStoreDoc, branch.id, context),
    }
  } finally {
    await harness.close(context)
  }
}
