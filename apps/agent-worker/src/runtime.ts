import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import * as completions from "@earendil-works/pi-ai/api/openai-completions"
import { createModels, createProvider } from "@earendil-works/pi-ai/models"
import {
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  type Wake,
} from "@earendil-works/pi-durable"
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare"
import { ProgressParameters } from "@narumitw/sumire-progress"
import { readBounded } from "./protocol.js"

const host = "http://host:8080"

export async function openChat(
  storage: DurableObjectStorage,
  token: string,
  onWake: (wake: Wake) => void,
) {
  const models = createModels()
  const model = { provider: "fixture", modelId: "offline" }
  models.setProvider(
    createProvider({
      id: model.provider,
      api: completions,
      auth: {
        apiKey: { name: "Local fixture", resolve: async () => ({ auth: { apiKey: token } }) },
      },
      models: [
        {
          id: model.modelId,
          name: "Offline",
          provider: model.provider,
          api: "openai-completions",
          baseUrl: `${host}/v1`,
          input: ["text"],
          reasoning: false,
          contextWindow: 32000,
          maxTokens: 2048,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        },
      ],
    }),
  )

  const registry = createRegistry()
  registry.install(
    defineExtension({
      name: "probe",
      tools: [
        defineTool({
          name: "check_progress",
          description: "Validate progress steps without saving changes.",
          parameters: ProgressParameters,
          replay: "safe",
          async execute(args, _api, ctx) {
            const timeout = AbortSignal.timeout(5000)
            const response = await fetch(`${host}/tools/check-progress`, {
              method: "POST",
              headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
              redirect: "error",
              body: JSON.stringify(args),
              signal: ctx.abortSignal ? AbortSignal.any([ctx.abortSignal, timeout]) : timeout,
            })
            if (!response.ok) {
              await response.body?.cancel()
              throw new Error("Progress validation failed")
            }
            return { output: [{ type: "text", text: await readBounded(response.body, 128) }] }
          },
        }),
      ],
    }),
  )
  const harness = await Harness.open(
    await openDurableObjectSqliteStorage(storage),
    {
      models,
      registry,
      onWake,
      settings: {
        retry: { enabled: true, maxRetries: 2, baseDelayMs: 500 },
        stream: { timeoutMs: 40000 },
        progress: { partialIntervalMs: 25 },
      },
    },
    context,
  )
  const root = await harness.root(context, { agent: { model, maxTurns: 3 } })
  return { harness, root }
}
