import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai"
import { type HarnessSettings, section, type ToolRegistration } from "@earendil-works/pi-durable"

export type ToolSpec = Omit<ToolRegistration, "execute" | "prepareArguments">
export interface Manifest {
  generations: Record<string, string>
  aliases: Record<string, string>
  servers?: string
  tools: ToolSpec[]
}

export interface ChatConfig {
  chatId: number
  epoch: number
  model: Model<Api>
  thinking: ModelThinkingLevel
  cwd: string
  systemPrompt: string
  canvas?: string
  mcp: boolean
  progress: boolean
  codemode: boolean
  timeoutMs: number
  settings: HarnessSettings
  manifest: Manifest
}

export function promptSections(
  systemPrompt: string,
  canvasInstructions: string | undefined,
  mcp: boolean,
) {
  return [
    section("system", () => systemPrompt, { tag: false }),
    section("tool_access", ({ agent }) => {
      const direct = agent.tools.map((tool) => tool.name)
      const indirect = direct.includes("codemode")
        ? agent.callable.map((tool) => tool.name).filter((name) => !direct.includes(name))
        : []
      return [
        ...(canvasInstructions ? [canvasInstructions] : []),
        "This chat's current tool access is listed below. Skills and conversation history describe capabilities, not tool authorization.",
        `Direct tools: ${direct.join(", ") || "none"}.`,
        `Additional tools through codemode: ${indirect.join(", ") || "none"}.`,
        "When asked to list tools, report only this chat's current tools. A skill or MCP server is not itself a callable tool.",
        "Use an available tool for the request before claiming it cannot run. Do not ask the user to supply a tool result or infer that the source cannot be read.",
        mcp
          ? [
              "The shared bot policy permits MCP server access. A missing MCP tool can mean a discovery or connection failure, an empty server tool list, or a tool policy limit.",
              direct.includes("codemode")
                ? "For a missing MCP tool, use codemode searchTools/describeNamespace once to retry discovery. Only call tools returned by discovery. If the tool is still absent, report that discovery did not provide it and ask the administrator to check the connection and tool policy."
                : "Codemode is not enabled in the shared bot policy. Do not use it for discovery. If an MCP tool is absent, report that it is currently unavailable and ask the administrator to check the connection and tool policy.",
              "Do not claim that missing discovery results prove missing authorization.",
            ].join(" ")
          : "If the required tool is absent, report that it is unavailable and ask the administrator to check shared tool permissions in the Web UI.",
      ].join("\n")
    }),
  ]
}
