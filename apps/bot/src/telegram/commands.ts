import { type CommandId, commandIds, type Policy } from "@narumitw/sumire-policy"
import type { Bot, Context } from "grammy"
import type { Settings } from "../config/settings.js"
import type { Logger } from "../logging.js"
import { addressedCommandName } from "./messages.js"

const descriptions: Record<CommandId, string> = {
  start: "開始使用助理",
  help: "查看可用指令",
  f: "將內容整理成文章",
  t: "查詢股票、虛擬貨幣或匯率",
  bash: "直接執行離線 just-bash 指令",
  reset: "清除這個 chat 的對話狀態",
  cancel: "取消目前任務",
  id: "顯示 chat ID 與 user ID",
  allow: "Request chat access approval",
  admin: "Open the administration WebUI",
}

/** Only a deny filter: an untagged token must never trigger command execution. */
export function commandForGuard(context: Context) {
  const message = context.message
  const text = message?.text ?? message?.caption
  if (!message || !text) return
  const entities = message.text === undefined ? message.caption_entities : message.entities
  const entity = entities?.find((e) => e.type === "bot_command" && e.offset === 0)
  if (!entity && !text.startsWith("/")) return
  const token = entity ? text.slice(1, entity.length) : (text.slice(1).split(/\s/u, 1)[0] ?? "")
  const name = addressedCommandName(token, context.me.username)
  return commandIds.find((id) => id === name)
}

export function commandEnabled(policy: Policy, id: CommandId) {
  return !policy.slashCommands.paused && policy.slashCommands.enabled.includes(id)
}

// Telegram scopes cannot express chat admission. Check that separately at dispatch.
export function commandAvailable(
  policy: Policy,
  id: CommandId,
  settings: Settings,
  privateAdmin: boolean,
) {
  if (!commandEnabled(policy, id)) return false
  if (id === "admin") return privateAdmin
  if (id === "bash") return settings.vmBackend === "native" && policy.tools.includes("native_bash")
  return true
}

export function createCommandMenu(api: Bot["api"], settings: Settings, logger: Logger) {
  let latest: Policy | undefined
  let running: Promise<void> | undefined

  async function update(policy: Policy, adminId?: number) {
    const commands = commandIds
      .filter((id) => commandAvailable(policy, id, settings, adminId !== undefined))
      .map((command) => ({ command, description: descriptions[command] }))
    const options =
      adminId === undefined ? {} : { scope: { type: "chat" as const, chat_id: adminId } }
    try {
      if (commands.length) await api.setMyCommands(commands, options)
      else await api.deleteMyCommands(options)
    } catch {
      logger.warn("Could not register Telegram command menu", {
        "telegram.scope": adminId === undefined ? "default" : "admin",
      })
    }
  }

  async function drain() {
    try {
      while (latest) {
        const policy = latest
        latest = undefined
        await update(policy)
        if (settings.botAdminId !== undefined) await update(policy, settings.botAdminId)
      }
    } finally {
      running = undefined
    }
  }

  return {
    sync(policy: Policy) {
      // Finish both scopes in order, then publish only the newest queued selection.
      latest = policy
      running ??= Promise.resolve().then(drain)
      return running
    },
    idle: () => running,
  }
}
