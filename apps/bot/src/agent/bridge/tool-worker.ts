import {
  awaitWithContext,
  BACKGROUND_CONTEXT,
  type Context,
  withAbortSignal,
  withCancel,
} from "@earendil-works/chord/context"
import {
  LiveDoc,
  type SubmissionId,
  type ToolExecutionApi,
  type ToolRegistration,
  type Tx,
} from "@earendil-works/pi-durable"
import {
  OutboxDoc,
  ProjectBindingDoc,
  SceneBindingDoc,
  SceneConversationDoc,
} from "../durable/state.js"
import {
  commitTimeout,
  isObject,
  maxSteps,
  type ToolPost,
  type ToolRead,
  type ToolReply,
  toolReply,
  toolTimeout,
} from "./tool-protocol.js"
import { result as responseData } from "./wire.js"

// Omit Telegram input (possibly large inline images), other conversations and
// unrelated live output. Only fields modified by the existing tools are writable.
const writable = [
  "openingCanvas",
  "canvasId",
  "sceneIds",
  "projectBuildFailed",
  "projectRetryReference",
  "projectPreview",
  "media",
] as const
function update(target: object, value: Record<string, unknown>, keys: readonly string[]) {
  for (const key of keys) {
    if (Object.hasOwn(value, key)) Reflect.set(target, key, value[key])
    else Reflect.deleteProperty(target, key)
  }
}

function transaction(tx: Tx, api: ToolExecutionApi) {
  const { conversationId, taskId } = api
  const edits: ((value: Record<string, unknown>) => void)[] = []
  async function read(request: ToolRead) {
    switch (request.kind) {
      case "task": {
        const task = await tx.task(taskId)
        return task && { abortRequested: task.abortRequested, state: { status: task.state.status } }
      }
      case "submission":
      case "request": {
        const submission =
          "key" in request
            ? await tx.submissionByRequest(conversationId, request.key)
            : await tx.submission(request.id as SubmissionId)
        if (!submission || submission.conversationId !== conversationId) return
        const { id, requestId, type, status } = submission
        return { id, requestId, type, status, conversationId }
      }
      case "live": {
        const { run, tools } = await tx.doc(LiveDoc, conversationId)
        edits.push(() => {
          throw new Error("Live state is read-only")
        })
        return {
          run: run && { inputs: run.inputs },
          tools: tools
            ?.filter((slot) => slot.taskId === taskId)
            .map(({ taskId, callId }) => ({ taskId, callId })),
        }
      }
      case "outbox": {
        const pending = (await tx.doc(OutboxDoc)).pending.filter(
          (item) => item.conversationId === conversationId,
        )
        edits.push(({ pending: changed }) => {
          if (!Array.isArray(changed) || changed.length !== pending.length)
            throw new Error("Invalid outbox change")
          for (const [index, item] of pending.entries()) {
            const value: unknown = changed[index]
            if (
              !isObject(value) ||
              value.requestId !== item.requestId ||
              value.conversationId !== conversationId
            )
              throw new Error("Outbox scope mismatch")
            update(item, value, writable)
          }
        })
        return { pending: pending.map(({ content: _content, ...item }) => item) }
      }
      case "project": {
        const binding = await tx.doc(ProjectBindingDoc, request.key, {})
        edits.push((value) => update(binding, value, ["projectId", "retryReference", "canvasId"]))
        return binding
      }
      case "scene": {
        const binding = await tx.doc(SceneBindingDoc, request.key, null)
        edits.push((value) => update(binding, value, ["sceneId"]))
        return binding
      }
      case "scenes": {
        const scenes = await tx.doc(SceneConversationDoc, conversationId, request.key, null)
        edits.push((value) => update(scenes, value, ["sceneIds"]))
        return scenes
      }
    }
  }
  return { read, edits }
}

type Step = (next: string, context: Context, value?: unknown) => Promise<ToolReply>

async function commit(api: ToolExecutionApi, parent: Context, next: string, step: Step) {
  const rollback = new Error("Tool rolled back")
  const { context, cancel } = withCancel(parent)
  // Pi stages drafts before it opens the SQLite write transaction. This callback
  // may await HTTP, but must not re-enter the same Harness for authorization.
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await api.commit(async (tx) => {
      timer = setTimeout(cancel, commitTimeout)
      const { read, edits } = transaction(tx, api)
      let message = await step(next, context)
      while (message.kind === "read")
        message = await step(message.next, context, await read(message.read))
      if (message.kind === "rollback") {
        next = message.next
        throw rollback
      }
      if (message.kind !== "apply") throw new Error("Invalid tool transaction")
      next = message.next
      for (const { index, value } of message.changes) {
        const edit = edits[index]
        if (!edit) throw new Error("Tool document was not opened")
        edit(value)
      }
      context.abortSignal?.throwIfAborted()
    }, context)
  } catch (error) {
    if (error !== rollback) throw error
  } finally {
    clearTimeout(timer)
  }
  return step(next, parent)
}

export function remoteToolExecute(name: string, post: ToolPost): ToolRegistration["execute"] {
  return async (args, api, parent) => {
    parent.abortSignal?.throwIfAborted()
    const { conversationId, taskId, callId } = api
    const scope = { conversationId, taskId, callId }
    const identity = { id: crypto.randomUUID(), name }
    const { context, cancel } = withCancel(parent)
    const timer = setTimeout(cancel, toolTimeout)
    let steps = 0
    let done = false
    function request(op: string, fields: object, ctx: Context) {
      ctx.abortSignal?.throwIfAborted()
      if (++steps > maxSteps) throw new Error("Too many tool steps")
      return awaitWithContext(
        post(op, { ...identity, ...fields }, ctx.abortSignal, scope)
          .then(responseData)
          .then((data) => toolReply.parse(data)),
        ctx,
      )
    }
    const step: Step = (next, ctx, value) => request("tool.step", { next, value }, ctx)
    try {
      const { model } = await api.agent(context)
      let message = await request(
        "tool.start",
        { args, model, outputWindow: api.outputWindow },
        context,
      )
      while (message.kind !== "done") {
        if (message.kind === "commit") message = await commit(api, context, message.next, step)
        else if (message.kind === "wait") message = await step(message.next, context)
        else throw new Error("Unexpected tool message")
      }
      done = true
      const { output, diagnostics, result, error } = message
      const { text, droppedBytes, droppedLines } = output
      if (api.outputWindow && droppedBytes) {
        api.output(text, { bytes: droppedBytes, newlines: droppedLines, endsWithNewline: true })
      } else {
        if (text) api.output(text)
        if (droppedBytes && !result?.output)
          api.diagnostic({
            severity: "warn",
            code: "truncated",
            message: `Output truncated to its beginning: ${droppedLines} lines, ${droppedBytes} bytes dropped`,
          })
      }
      for (const item of diagnostics) api.diagnostic(item)
      if (error !== undefined || !result) throw new Error(error ?? "Missing tool result")
      return result
    } finally {
      clearTimeout(timer)
      if (!done && steps) {
        // The original signal is already cancelled. Bound cleanup independently.
        const signal = AbortSignal.timeout(2000)
        const abort = async () => (await post("tool.abort", identity, signal, scope)).body?.cancel()
        await awaitWithContext(abort(), withAbortSignal(signal, BACKGROUND_CONTEXT)).catch(() => {})
      }
    }
  }
}
