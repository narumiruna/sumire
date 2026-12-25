import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context"
import type { CommandContext, Context } from "grammy"
import type { AdminStore } from "../admin/store.js"
import { createNativeShell } from "../agent/coding-execution.js"
import { maxSeconds } from "../agent/just-bash.js"
import type { Settings } from "../config/settings.js"
import { commandAvailable, commandEnabled } from "./commands.js"
import { maxTelegramMessageChars } from "./delivery.js"
import { sanitizeTelegramText } from "./rendering.js"

function formatOutput(output: string, exitCode: number): string {
  // Bound cleanup too: a worker can return much more than one Telegram message.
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
): Promise<string> {
  const shell = await createNativeShell(settings, chatId, authorize)
  try {
    let output = ""
    const result = await shell.exec(
      command,
      {
        timeout: maxSeconds,
        onOutput(text) {
          output += text
        },
      },
      withAbortSignal(signal, BACKGROUND_CONTEXT),
    )
    if (result.ok) return formatOutput(output, result.value.exitCode)
    if (result.error.code === "timeout") return `指令執行逾時（上限 ${maxSeconds} 秒）。`
    throw result.error
  } finally {
    await shell.cleanup(BACKGROUND_CONTEXT)
  }
}

export async function replyBash(
  context: CommandContext<Context>,
  settings: Settings,
  control: AdminStore,
  signal: AbortSignal,
): Promise<void> {
  const chatId = context.chat.id
  const options = { reply_parameters: { message_id: context.msg.message_id } }
  const { policy } = control.snapshot()
  if (signal.aborted || !commandEnabled(policy, "bash") || !control.allows(chatId)) return
  if (!commandAvailable(policy, "bash", settings, false)) {
    await context.reply("使用 /bash 需要 native 模式和 native_bash 權限。", options)
    return
  }
  if (!context.match) {
    await context.reply("請使用 /bash <指令>，例如 /bash echo hello。", options)
    return
  }
  const allowed = () =>
    !signal.aborted &&
    control.allowsTool(chatId, "native_bash") &&
    commandEnabled(control.snapshot().policy, "bash")
  const text = await execute(settings, chatId, context.match, signal, () => {
    if (!allowed()) throw new Error("Native shell access revoked")
  }).catch(() => "無法執行 just-bash 指令。")
  if (!allowed()) return
  // Workspace contents must never be interpreted as Markdown or published to Morsel.
  await context.replyWithRichMessage(
    { blocks: [{ type: "pre", text }], skip_entity_detection: true },
    options,
  )
}
