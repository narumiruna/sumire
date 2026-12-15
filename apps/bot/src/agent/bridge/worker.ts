import { Buffer } from "node:buffer"
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import {
  type ConversationId,
  createRegistry,
  defineExtension,
  Harness,
  LiveDoc,
  section,
  type ToolRegistration,
  type Wake,
} from "@earendil-works/pi-durable"
import {
  type DurableObjectSqliteStorage,
  openDurableObjectSqliteStorage,
} from "@earendil-works/pi-durable/storage/sqlite/cloudflare"
import { createEditTool } from "@earendil-works/pi-durable/tools"
import { createDurableInspector } from "../../admin/durable-inspector.js"
import type { Logger } from "../../logging.js"
import {
  createDurableCodemode,
  createToolSelectionExtension,
  guardDurableTool,
} from "../durable/codemode.js"
import { migrateCodemodeStores } from "../durable/migration.js"
import { createProgressExtension } from "../durable/progress.js"
import { DurableSession } from "../durable/session.js"
import { BotSessionDoc } from "../durable/state.js"
import { type ChatConfig, type Manifest, promptSections } from "./config.js"
import { createWorkerModelRuntime, modelConversation } from "./model.js"
import { createSessionHandler } from "./session-worker.js"
import { remoteToolExecute } from "./tool-worker.js"
import { inputDigest, post, result, type WorkScope } from "./wire.js"

async function liveScope(harness: Harness, conversationId: number): Promise<WorkScope> {
  const id = conversationId as ConversationId
  return harness.commit(async (tx) => {
    const { run } = await tx.doc(LiveDoc, id)
    if (!run?.inputs.length) throw new Error("No active input")
    const requests: string[] = []
    for (const input of run.inputs) {
      const placed = await tx.submission(input)
      if (
        placed?.type !== "input" ||
        placed.conversationId !== id ||
        !placed.requestId ||
        placed.status !== "placed"
      )
        throw new Error("Unbound durable input")
      requests.push(placed.requestId)
    }
    return { conversationId, requests }
  }, context)
}

export async function openAgent(
  disk: DurableObjectSqliteStorage,
  chatId: number,
  owner: string,
  token: string,
  onWake: (wake: Wake) => void,
  cleanup: () => Promise<void>,
): Promise<{
  harness: Harness
  session: DurableSession<import("@earendil-works/pi-ai").Models>
  handle: ReturnType<typeof createSessionHandler>
}> {
  const send = (op: string, data: unknown, signal?: AbortSignal, scope?: WorkScope) =>
    post("http://sumire:8788/rpc", token, { chatId, owner, op, scope, data }, signal)
  const call = (op: string, data: unknown, signal?: AbortSignal, scope?: WorkScope) =>
    send(op, data, signal, scope).then(result)
  const config = (await call("config", null, AbortSignal.timeout(10000))) as ChatConfig
  if (config.chatId !== chatId) throw new Error("Chat binding mismatch")
  const log = (level: string) => (message: string, details?: unknown) => {
    void call("log", { level, message, details }, AbortSignal.timeout(5000)).catch(() => {})
  }
  const logger: Logger = {
    info: log("info"),
    debug: log("debug"),
    warn: log("warn"),
    error: log("error"),
  }
  const registry = createRegistry()
  let harness: Harness | undefined
  let ready = false
  const admitted = () => {
    if (!harness || !ready) throw new Error("Admission not ready")
    return harness
  }
  const getHarness = () => {
    if (!harness) throw new Error("Harness not open")
    return harness
  }
  const runtime = createWorkerModelRuntime(config.model, async (op, data, signal) => {
    const current = admitted()
    const scope = await liveScope(current, await modelConversation(current, data))
    return send(op, data, signal, scope)
  })
  let manifest = config.manifest
  const generations = () => manifest.generations
  registry.install(createToolSelectionExtension(getHarness))
  function install(tools: Manifest) {
    manifest = tools
    registry.install(
      defineExtension({
        name: "sumire",
        sections: [
          ...promptSections(config.systemPrompt, config.canvas, config.mcp),
          section("mcp_servers", () => manifest.servers),
        ],
        tools: manifest.tools.map((spec) => {
          const generation = manifest.generations[spec.name]
          if (!generation) throw new Error("Tool without generation")
          const tool: ToolRegistration = {
            ...spec,
            ...(spec.name === "edit"
              ? { prepareArguments: createEditTool().prepareArguments }
              : {}),
            async execute(args, api, ctx) {
              // Snapshot before execution: a continuation can run inside api.commit.
              const active = await liveScope(admitted(), api.conversationId)
              const execute = remoteToolExecute(spec.name, (op, data, signal, binding) =>
                send(op, data, signal, { ...active, ...binding, generation }),
              )
              return execute(args, api, ctx)
            },
          }
          return guardDurableTool(tool, generation, generations, admitted)
        }),
      }),
    )
  }
  install(manifest)
  if (config.progress)
    registry.install(
      createProgressExtension(async (api) => {
        await call("progress", null, undefined, {
          ...(await liveScope(admitted(), api.conversationId)),
          taskId: api.taskId,
          callId: api.callId,
        })
      }),
    )
  const vmScopes = new WeakMap<object, WorkScope>()
  const codemode = createDurableCodemode(
    config.timeoutMs,
    getHarness,
    generations,
    () => manifest.aliases,
    async (signal) => {
      if (config.mcp) install((await call("discover", null, signal)) as Manifest)
    },
    admitted,
    async (op, data, signal, binding) => {
      if (op === "codemode.start")
        vmScopes.set(binding, await liveScope(admitted(), binding.conversationId))
      const scope = vmScopes.get(binding)
      if (!scope) throw new Error("No active script")
      return call(op, data, signal, { ...scope, ...binding })
    },
  )
  registry.install({ ...codemode, tools: config.codemode ? codemode.tools : [] })
  const storage = await openDurableObjectSqliteStorage(disk)
  try {
    harness = await Harness.open(
      storage,
      {
        registry,
        models: runtime,
        settings: config.settings,
        onWake,
        onReport: (report) =>
          logger.warn("Durable runtime report", {
            "event.name": "pi.runtime.report",
            "pi.report_kind": report.kind,
          }),
      },
      context,
    )
    await migrateCodemodeStores(harness, context)
    await harness.root(context, {
      agent: {
        model: { provider: config.model.provider, modelId: config.model.id },
        thinkingLevel: config.thinking,
        cwd: config.cwd,
      },
    })
    const inspectionOwner = harness
    const inspection = createDurableInspector(
      {
        conversation: storage.conversation.bind(storage),
        scanConversations: storage.scanConversations.bind(storage),
        task: storage.task.bind(storage),
        scanTasks: storage.scanTasks.bind(storage),
        entry: storage.entry.bind(storage),
        scanEntries: storage.scanEntries.bind(storage),
        scanDocuments: storage.scanDocuments.bind(storage),
        findDocument: storage.findDocument.bind(storage),
        document: storage.document.bind(storage),
      },
      async (readContext) =>
        (await inspectionOwner.snapshot(BotSessionDoc, readContext))?.activeConversation,
      chatId,
    )

    const session = await DurableSession.open({
      harness,
      registry,
      inspection,
      chatId,
      model: config.model,
      thinkingLevel: config.thinking,
      modelRuntime: runtime,
      systemPrompt: config.systemPrompt,
      sessionFile: `durable-object:${chatId}`,
      cwd: config.cwd,
      nativeTools: [],
      logger,
      trustKey: `admin:${config.epoch}`,
      async authorizeInput(conversationId, requestId, content, target) {
        await call("admit", { conversationId, requestId, digest: inputDigest(content), target })
      },
      async authorizeMedia() {
        await call("media.check", null)
      },
      files: {
        async prune(files) {
          await call("media.prune", files)
        },
        async remove(file) {
          await call("media.remove", file)
        },
        async read(file) {
          return Buffer.from((await call("media.read", file)) as string, "base64")
        },
      },
      cleanup: async () => {
        ready = false
        await cleanup()
      },
    })
    ready = true
    return { harness, session, handle: createSessionHandler(session) }
  } catch (error) {
    if (harness) await harness.close(context)
    else await storage.close(context)
    throw error
  }
}
