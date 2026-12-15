import { randomUUID } from "node:crypto"
import type { Api, Model } from "@earendil-works/pi-ai"
import type { ModelRuntime } from "@earendil-works/pi-coding-agent"
import type { ToolRegistration } from "@earendil-works/pi-durable"
import type { ExecutionEnv } from "@earendil-works/pi-durable/env"
import type { Logger } from "../../logging.js"
import { type GeneratedMedia, GeneratedMediaFiles } from "../durable/media.js"
import { CodemodeHost } from "./codemode-node.js"
import type { ChatConfig, Manifest } from "./config.js"
import { Grants } from "./grants.js"
import { publicModel } from "./model.js"
import { streamHostModel } from "./model-host.js"
import { ToolHost } from "./tool-host.js"
import type { Envelope } from "./wire.js"

export interface Capabilities {
  chatId: number
  epoch: number
  directory: string
  runtime: ModelRuntime
  selectedModel: Model<Api>
  config: Omit<ChatConfig, "chatId" | "epoch" | "model" | "manifest">
  env?: () => ExecutionEnv
  currentEpoch(): number
  assertSessionPolicy(): void
  authorize(name: string): void
  authorizeMedia(): Promise<void>
  cleanup(): Promise<void>
  tools(): ToolRegistration[]
  generations(): Record<string, string>
  aliases(): Record<string, string>
  summary(): string | undefined
  ready(signal?: AbortSignal): Promise<void>
}

function json(value?: unknown) {
  return value === undefined ? new Response(null, { status: 204 }) : Response.json(value)
}

/** One revocable capability set per live Node registry entry. The service token
 * alone cannot start a model call or resume a capability after a policy change. */
export class HostChat {
  readonly owner = randomUUID()
  readonly #controller = new AbortController()
  readonly #tools: ToolHost
  readonly #vm: CodemodeHost
  readonly #files: GeneratedMediaFiles
  readonly #grants: Grants
  constructor(
    private readonly host: Capabilities,
    private readonly logger: Logger,
  ) {
    const { chatId, epoch, selectedModel: model, config, runtime, directory } = host
    this.#files = new GeneratedMediaFiles(directory)
    this.#vm = new CodemodeHost(config.timeoutMs)
    this.#tools = new ToolHost({
      lookup: (name) => host.tools().find((tool) => tool.name === name),
      authorize: host.authorize,
      models: runtime,
      env: host.env,
    })
    this.#grants = new Grants(
      directory,
      chatId,
      epoch,
      JSON.stringify([model.provider, model.id, config.thinking]),
    )
  }

  submission(data: unknown) {
    return this.#grants.issue(data, this.host.assertSessionPolicy)
  }

  abandon(requestId?: string) {
    this.#grants.abandon(requestId)
  }

  private manifest(): Manifest {
    const host = this.host
    return {
      generations: host.generations(),
      aliases: host.aliases(),
      servers: host.summary(),
      tools: host.tools().map(({ execute: _execute, prepareArguments: _prepare, ...spec }) => spec),
    }
  }

  async dispatch({ op, data, scope }: Envelope, aborted: AbortSignal): Promise<Response> {
    const signal = AbortSignal.any([aborted, this.#controller.signal])
    const host = this.host
    const { chatId, epoch, selectedModel: model } = host
    host.assertSessionPolicy()
    signal.throwIfAborted()
    switch (op) {
      case "config": {
        const config: ChatConfig = {
          ...host.config,
          chatId,
          epoch,
          model: publicModel(model),
          manifest: this.manifest(),
        }
        return json(config)
      }
      case "log": {
        const { level, message, details } = data as {
          level: string
          message: string
          details: object
        }
        if (
          (level === "error" || level === "warn" || level === "info" || level === "debug") &&
          typeof message === "string"
        )
          this.logger[level](message, { ...details, "telegram.chat_id": chatId })
        return json()
      }
      case "admit":
        this.#grants.admit(data)
        return json()
      case "media.prune":
        await this.#files.prune(data as GeneratedMedia[])
        return json()
      case "media.remove":
        await this.#files.remove(data as GeneratedMedia)
        return json()
      case "media.check":
        await host.authorizeMedia()
        return json()
      case "media.read": {
        await host.authorizeMedia()
        const bytes = await this.#files.read(data as GeneratedMedia)
        await host.authorizeMedia()
        return json(bytes.toString("base64"))
      }
      case "discover":
        host.authorize("codemode")
        await host.ready(signal)
        host.authorize("codemode")
        return json(this.manifest())
    }
    if (!scope) throw new Error("Missing work identity")
    this.#grants.check(scope)
    if (op === "model") {
      if (!(await host.runtime.checkAuth(model.provider, { signal })))
        throw new Error("Missing credentials")
      host.assertSessionPolicy()
      signal.throwIfAborted()
      return streamHostModel(
        model,
        host.runtime,
        data,
        signal,
        `${chatId}:${epoch}:${scope.conversationId}`,
      )
    }
    const { conversationId, taskId, callId } = scope
    if (!taskId || !callId) throw new Error("Missing tool identity")
    const binding = { conversationId, taskId, callId }
    if (op.startsWith("codemode.")) {
      host.authorize("codemode")
      const output = await this.#vm.call(op, data, binding)
      host.authorize("codemode")
      this.#grants.check(scope)
      return json(output)
    }
    if (op === "progress") {
      host.authorize("update_progress")
      return json()
    }
    if (op.startsWith("tool.")) {
      const { name } = data as { name: string }
      if (!scope.generation || host.generations()[name] !== scope.generation)
        throw new Error("Stale capability")
      host.authorize(name)
      if (op === "tool.start" && host.tools().find((tool) => tool.name === name)?.replay !== "safe")
        this.#grants.claim(taskId)
      return this.#tools.handle(op, data, signal, binding)
    }
    return new Response(null, { status: 404 })
  }

  async close() {
    this.#controller.abort()
    this.#tools.close()
    this.#grants.close()
    await this.#vm.close()
  }
}
