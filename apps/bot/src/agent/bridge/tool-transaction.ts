import { LiveDoc, type Tx } from "@earendil-works/pi-durable"
import {
  OutboxDoc,
  ProjectBindingDoc,
  SceneBindingDoc,
  SceneConversationDoc,
} from "../durable/state.js"
import { isObject, type ToolChange, type ToolRead, type ToolScope } from "./tool-protocol.js"

/** Node sees a detached draft, with object identity preserved for repeated reads. */
export function toolTransaction(scope: ToolScope, read: (request: ToolRead) => Promise<unknown>) {
  const documents = new Map<
    string,
    { index: number; value: Record<string, unknown>; before: string }
  >()
  const checkConversation = (id: unknown) => {
    if (id !== scope.conversationId) throw new Error("Tool conversation mismatch")
  }
  function address(token: unknown, args: unknown[]): ToolRead {
    if (token === OutboxDoc && !args.length) return { kind: "outbox" }
    if (token === LiveDoc) {
      checkConversation(args[0])
      return { kind: "live" }
    }
    // These tools only open existing bindings or initialize empty bindings.
    if (
      token === ProjectBindingDoc &&
      typeof args[0] === "string" &&
      isObject(args[1]) &&
      !Object.keys(args[1]).length
    )
      return { kind: "project", key: args[0] }
    if (token === SceneBindingDoc && typeof args[0] === "string" && args[1] === null)
      return { kind: "scene", key: args[0] }
    if (token === SceneConversationDoc && typeof args[1] === "string" && args[2] === null) {
      checkConversation(args[0])
      return { kind: "scenes", key: args[1] }
    }
    throw new Error("Unsupported tool document")
  }
  const tx = {
    async doc(token: unknown, ...args: unknown[]) {
      const request = address(token, args)
      const key = JSON.stringify(request)
      const cached = documents.get(key)
      if (cached) return cached.value
      const value = await read(request)
      if (!isObject(value)) throw new Error("Missing tool document")
      documents.set(key, { index: documents.size, value, before: JSON.stringify(value) })
      return value
    },
    task(id: number) {
      if (id !== scope.taskId) throw new Error("Tool task mismatch")
      return read({ kind: "task" })
    },
    submission(id: number) {
      return read({ kind: "submission", id })
    },
    submissionByRequest(id: number, key: string) {
      checkConversation(id)
      return read({ kind: "request", key })
    },
  }
  return {
    tx: tx as unknown as Tx,
    changes() {
      const changes: ToolChange[] = []
      for (const { index, value, before } of documents.values()) {
        if (JSON.stringify(value) !== before) changes.push({ index, value })
      }
      return changes
    },
  }
}
