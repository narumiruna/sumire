import path from "node:path"
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import type { ToolRegistration } from "@earendil-works/pi-durable"
import type { ExecutionEnv } from "@earendil-works/pi-durable/env"
import { createBashTool } from "@earendil-works/pi-durable/tools"
import type { ShellPolicy } from "../admin/shell.js"
import type { Settings } from "../config/settings.js"
import type { SaveChatAttachment } from "./durable/chat-attachments.js"
import { adaptTool, restrictedCodingTools } from "./durable/tools.js"
import { withHostBash } from "./host-bash.js"
import { RestrictedExecutionEnv } from "./just-bash.js"
import { type CanvasMount, createMountSpec } from "./restricted-filesystem.js"

export type CodingExecutionFactory = (
  options: ShellPolicy & {
    chatId: number
    currentCanvas?: () => CanvasMount | undefined
    skills: { name: string; filePath: string }[]
    authorize(name: string): void
  },
) => Promise<{
  cwd: string
  tools: ToolRegistration[]
  env?: () => ExecutionEnv
  close(): Promise<void>
  saveAttachment?: SaveChatAttachment
}>

export function codingWorkspace(settings: Settings, chatId: number) {
  const name = settings.vmBackend === "native" ? "native-workspace" : "workspace"
  return path.join(settings.botSessionLogDir, String(chatId), name)
}

export async function createNativeWorkspace(
  settings: Settings,
  chatId: number,
  authorize: (name: string) => void,
  skills: { name: string; filePath: string }[] = [],
  currentCanvas?: () => CanvasMount | undefined,
) {
  if (settings.vmBackend !== "native") throw new Error("Native shell is unavailable")
  // Telegram /bash shares the chat directory, not Pi's virtual skill or canvas mounts.
  const spec = await createMountSpec(codingWorkspace(settings, chatId), skills)
  return new RestrictedExecutionEnv(spec, authorize, currentCanvas)
}

export async function createCodingExecutionFactory(
  settings: Settings,
): Promise<CodingExecutionFactory> {
  if (settings.vmBackend === "native") {
    return async ({ chatId, authorize, skills, currentCanvas, ...policy }) => {
      const env = await createNativeWorkspace(settings, chatId, authorize, skills, currentCanvas)
      const bash = createBashTool()
      // Never install the host environment on the Harness: only Pi's bash gets it.
      const hostBash: typeof bash = {
        ...bash,
        replay: "unsafe",
        description: `${bash.description} Runs on the bot host without a sandbox. Use relative paths for this chat's files; /workspace, /skills and /threejs are virtual paths, not host mounts. Use restricted file tools or just_bash for canvas files.`,
        execute(args, api, context) {
          return withHostBash(env, policy, context, (host, scoped) =>
            bash.execute(args, { ...api, env: host }, scoped),
          )
        },
      }
      return {
        cwd: env.cwd,
        tools: [...(await restrictedCodingTools()), hostBash],
        env: () => env,
        close: () => env.cleanup(context),
        saveAttachment: (filename, bytes, signal) => env.saveAttachment(filename, bytes, signal),
      }
    }
  }

  const { GondolinSandbox, SandboxCapacity, guestWorkdir, gondolinCodingTools } = await import(
    "@narumitw/sumire-pi-gondolin"
  )
  const capacity = new SandboxCapacity()
  return async ({ chatId, ...options }) => {
    const sandbox = new GondolinSandbox({
      workspace: codingWorkspace(settings, chatId),
      capacity,
      ...options,
    })
    return {
      cwd: guestWorkdir,
      tools: await gondolinCodingTools(sandbox, adaptTool),
      close: () => sandbox.close(),
      saveAttachment: (filename, bytes, signal) =>
        sandbox.run("read_chat_attachment", signal, 60, async (vm, scopedSignal) => {
          const directory = `${guestWorkdir}/telegram-attachments`
          await vm.fs.mkdir(directory, { recursive: true, signal: scopedSignal })
          const file = `${directory}/${filename}`
          await vm.fs.writeFile(file, bytes, { signal: scopedSignal })
          return file
        }),
    }
  }
}
