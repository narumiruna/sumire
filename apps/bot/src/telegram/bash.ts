import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context"
import type { CommandContext, Context } from "grammy"
import { createShellPolicy, type ShellControl, type ShellPolicy } from "../admin/shell.js"
import { createNativeWorkspace } from "../agent/coding-execution.js"
import { withHostBash } from "../agent/host-bash.js"
import type { Settings } from "../config/settings.js"
import { commandAvailable, commandEnabled } from "./commands.js"
import { maxTelegramMessageChars } from "./delivery.js"
import { sanitizeTelegramText } from "./rendering.js"

const maxSeconds = 30

function formatOutput(output: string, exitCode: number): string {
  const tail = output.slice(-2 * maxTelegramMessageChars)
  const text = sanitizeTelegramText(tail)
  const status = `exit ${exitCode}`
  if (tail === output && !text.trim()) return status
  const suffix = exitCode === 0 ? "" : `\n${status}`
  const chars = Array.from(text)
  const limit = maxTelegramMessageChars - suffix.length
  if (tail === output && chars.length <= limit) return text + suffix
  const marker = "（已省略前段輸出）\n"
  const keep = limit - marker.length
  return marker + chars.slice(-keep).join("") + suffix
}

async function execute(
  settings: Settings,
  chatId: number,
  command: string,
  signal: AbortSignal,
  authorize: () => void,
  policy: ShellPolicy,
): Promise<string> {
  const deadline = AbortSignal.timeout(maxSeconds * 1000)
  const scoped = withAbortSignal(AbortSignal.any([signal, deadline]), BACKGROUND_CONTEXT)
  const workspace = await createNativeWorkspace(settings, chatId, authorize)
  try {
    let output = ""
    const result = await withHostBash(workspace, policy, scoped, (shell, context) =>
      shell.exec(
        command,
        {
          onOutput(text) {
            // Retain one extra code unit so formatOutput can detect a discarded prefix.
            output = (output + text).slice(-(2 * maxTelegramMessageChars + 1))
          },
        },
        context,
      ),
    )
    if (!result.ok) throw result.error
    return formatOutput(output, result.value.exitCode)
  } catch (error) {
    if (deadline.aborted) return `指令執行逾時（上限 ${maxSeconds} 秒）。`
    throw error
  } finally {
    await workspace.cleanup(BACKGROUND_CONTEXT)
  }
}

export async function replyBash(
  context: CommandContext<Context>,
  settings: Settings,
  services: ShellControl,
  signal: AbortSignal,
): Promise<void> {
  const { store: control } = services
  const chatId = context.chat.id
  const options = { reply_parameters: { message_id: context.msg.message_id } }
  const { policy } = control.snapshot()
  if (signal.aborted || !commandEnabled(policy, "bash") || !control.allows(chatId)) return
  if (!commandAvailable(policy, "bash", settings, false)) {
    await context.reply("使用 /bash 需要 native 模式和 bash 權限。", options)
    return
  }
  if (!context.match) {
    await context.reply("請使用 /bash <指令>，例如 /bash echo hello。", options)
    return
  }
  const allowed = () =>
    !signal.aborted &&
    control.allowsTool(chatId, "bash") &&
    commandEnabled(control.snapshot().policy, "bash")
  const authorize = () => {
    if (!allowed()) throw new Error("Host shell access revoked")
  }
  const policyForShell = createShellPolicy(services, authorize)
  const text = await execute(
    settings,
    chatId,
    context.match,
    signal,
    authorize,
    policyForShell,
  ).catch(() => "無法執行 Bash 指令。")
  if (!allowed()) return
  // Workspace contents must never be interpreted as Markdown or published to Morsel.
  await context.replyWithRichMessage(
    { blocks: [{ type: "pre", text }], skip_entity_detection: true },
    options,
  )
}
