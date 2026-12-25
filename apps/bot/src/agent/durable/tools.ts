import type { JsonValue } from "@earendil-works/chord/json"
import type {
  ExtensionAPI,
  ExtensionFactory,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent"
import {
  defineTool,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable"
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node"
import { createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools"
import type { TSchema } from "typebox"
import { createJustBashTool, RestrictedExecutionEnv } from "../just-bash.js"

export type NativeTool = ToolDefinition<TSchema>

export function isCodemodeCallable(tool: Pick<NativeTool, "exposure">): boolean {
  return tool.exposure !== "model-only" && tool.exposure !== "hidden"
}

/** Discard optional undefined fields before values cross durable's JSON-only storage boundary. */
export function jsonValue<T>(value: T): T & JsonValue {
  return JSON.parse(JSON.stringify(value))
}

export async function collectTools(factory: ExtensionFactory): Promise<ToolDefinition[]> {
  const tools: ToolDefinition[] = []
  await factory({
    getSettings: () => ({}),
    getAllTools: () => [],
    registerTool: (tool: ToolDefinition) => {
      tools.push(tool)
    },
  } as unknown as ExtensionAPI)
  return tools
}

export function adaptTool(tool: NativeTool) {
  return defineTool({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    constrainedSampling: tool.constrainedSampling,
    structuredOutputSchema: tool.outputSchema,
    callers:
      tool.exposure === "hidden"
        ? []
        : tool.exposure === "model-only"
          ? ["model"]
          : tool.exposure === "codemode"
            ? ["tools"]
            : undefined,
    deferred: tool.exposure === "deferred" ? true : undefined,
    // External capabilities are unsafe unless repeating their effects is proven safe.
    replay: "unsafe",
    executionMode: tool.executionMode,
    prepareArguments: tool.prepareArguments,
    async execute(args, api, context) {
      context.abortSignal?.throwIfAborted()
      // Harness prepares and validates arguments for both direct and nested calls.
      const result = await tool.execute(
        api.callId,
        args,
        context.abortSignal,
        undefined,
        undefined as never,
      )
      return durableToolResult(result)
    },
  })
}

/** Keep model output, program data, and UI details on separate durable channels. */
export function durableToolResult(
  result: Awaited<ReturnType<NativeTool["execute"]>>,
): ToolExecutionResult {
  return jsonValue({
    output: result.content,
    structuredOutput:
      result.structuredContent === undefined ? undefined : jsonValue(result.structuredContent),
    details: result.details === undefined ? undefined : jsonValue(result.details),
    isError: result.isError,
    usage: result.usage,
    control: result.terminate ? { terminate: true } : undefined,
  })
}

export async function codingToolDefinitions(bash: ToolRegistration): Promise<ToolRegistration[]> {
  return [
    {
      ...createReadTool({ images: await createNodePhotonImages({ worker: false }) }),
      replay: "safe",
    },
    { ...bash, replay: "unsafe" },
    { ...createEditTool(), replay: "unsafe" },
    { ...createWriteTool(), replay: "unsafe" },
  ]
}

/** Shell admission includes its own deadline. File tools hold the same lease for the entire call. */
export async function restrictedCodingTools(): Promise<ToolRegistration[]> {
  const tools = await codingToolDefinitions(createJustBashTool())
  return tools.map((tool): ToolRegistration => {
    if (tool.name === "just_bash") return tool
    const paths =
      tool.name === "read"
        ? "Use paths relative to /workspace or absolute paths under /workspace, the current authorized /threejs/<canvasId>/ or approved /skills/<name> directories."
        : "Use this chat's /workspace or the current authorized /threejs/<canvasId>/."
    return {
      ...tool,
      description: `${tool.description} ${paths}`,
      async execute(args, api, context) {
        if (!(api.env instanceof RestrictedExecutionEnv))
          throw new Error("Missing restricted filesystem")
        return api.env.runFileTool(tool.name, context, (scoped) => tool.execute(args, api, scoped))
      },
    }
  })
}
