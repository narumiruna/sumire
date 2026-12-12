import { type MessageKey, t } from "./i18n.js"

export const countNouns = {
  chat: "count.chat",
  tool: "count.tool",
  server: "count.server",
  provider: "count.provider",
  source: "count.source",
  "server gate": "count.serverGate",
  skill: "count.skill",
  "model setting": "count.modelSetting",
  entry: "count.entry",
  "recorded access decision": "count.decision",
  "save/application record": "count.saveRecord",
  "failed application": "count.failedApplication",
  "total token": "count.totalToken",
  "task record": "count.taskRecord",
  conversation: "count.conversation",
  "published tool name": "count.publishedTool",
  "unsaved change": "count.unsaved",
  "pending policy change": "count.pendingPolicy",
  "tool/server name": "count.toolServer",
  "matching tool": "count.matchingTool",
  "matching server": "count.matchingServer",
  "tool name": "count.toolName",
  "source group": "count.sourceGroup",
} as const satisfies Record<string, MessageKey>

/** i18next selects the language-specific count form. */
export function countText(count: number, singular: keyof typeof countNouns) {
  return t(countNouns[singular], { count })
}
