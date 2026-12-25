import { lstat, mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import type { ToolRegistration } from "@earendil-works/pi-durable"
import type { ExecutionEnv } from "@earendil-works/pi-durable/env"
import type { Settings } from "../config/settings.js"
import type { SaveChatAttachment } from "./durable/chat-attachments.js"
import { adaptTool, nativeCodingTools } from "./durable/tools.js"
import { JustBashExecutionEnv } from "./just-bash.js"

export type CodingExecutionFactory = (options: {
  chatId: number
  skills: { name: string; filePath: string }[]
  authorize(name: string): void
  shellEnvironment(signal?: AbortSignal): Promise<NodeJS.ProcessEnv>
  authorizeShell(): (environment: NodeJS.ProcessEnv) => void
}) => Promise<{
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

async function ensureDirectory(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  if (!(await lstat(directory)).isDirectory()) throw new Error("Expected a workspace directory")
}

export async function createNativeShell(settings: Settings, chatId: number, authorize: () => void) {
  if (settings.vmBackend !== "native") throw new Error("Native shell is unavailable")
  // Never follow a guest's saved paths on the host.
  const cwd = codingWorkspace(settings, chatId)
  await ensureDirectory(cwd)
  return new JustBashExecutionEnv(cwd, authorize)
}

export async function createCodingExecutionFactory(
  settings: Settings,
): Promise<CodingExecutionFactory> {
  if (settings.vmBackend === "native") {
    return async ({ chatId, authorize }) => {
      const env = await createNativeShell(settings, chatId, () => authorize("bash"))
      const { cwd } = env
      return {
        cwd,
        tools: await nativeCodingTools(),
        env: () => env,
        close: () => env.cleanup(context),
        async saveAttachment(filename, bytes, signal) {
          const directory = path.join(cwd, "telegram-attachments")
          await ensureDirectory(directory)
          signal?.throwIfAborted()
          authorize("read_chat_attachment")
          const file = path.join(directory, filename)
          await writeFile(file, bytes, { flag: "wx", mode: 0o600, signal })
          return file
        },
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
