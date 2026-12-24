import { readFileSync } from "node:fs"
import path from "node:path"
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import type { ToolExecutionApi } from "@earendil-works/pi-durable"
import { expect, it, vi } from "vitest"
import {
  buildProjectTool,
  openCanvasTool,
  readProjectTool,
  threejsSkillsPath,
  unpublishSceneTool,
} from "../src/index.js"

const api = { callId: "fixture" } as ToolExecutionApi
const limits = { sourceBytes: 128 * 1024 * 1024, files: 384 }

it("registers the three model-driven, non-replayable mutations", async () => {
  const canvas = { canvasId: "scene", url: "https://example.org/three/scene", canvasRevision: 1 }
  const open = vi.fn(async () => canvas)
  const build = vi.fn(async () => ({ revision: 1 }))
  const unpublish = vi.fn(async () => ({ id: "scene", url: "https://example.org/three/scene" }))
  const tools = [
    openCanvasTool(open),
    buildProjectTool(true, limits, build),
    unpublishSceneTool(unpublish),
  ] as const
  expect(tools.map((tool) => tool.name)).toEqual([
    "threejs_open_canvas",
    "threejs_build_project",
    "threejs_unpublish_scene",
  ])
  for (const tool of tools) {
    expect(tool).toMatchObject({
      callers: ["model"],
      executionMode: "sequential",
      replay: "unsafe",
      parameters: { type: "object", additionalProperties: false },
    })
    expect((await tool.execute({ owner: "untrusted" }, api, context)).isError).toBe(true)
  }
  const opened = await tools[0].execute({}, api, context)
  expect(opened.isError).toBeFalsy()
  expect(opened.details).toEqual({ ...canvas, delivered: true, status: "published" })
  expect(opened.output?.[0]).toMatchObject({
    text: expect.stringContaining(JSON.stringify(opened.details)),
  })
  expect(open).toHaveBeenCalledExactlyOnceWith(api, context)
  const result = await tools[1].execute({ path: "scene" }, api, context)
  expect(JSON.stringify(result.output)).toContain("published on the original public canvas")
  expect(result.details).toEqual({
    stage: "final",
    revision: 1,
    published: true,
    nextAction: "complete",
  })
  expect(build).toHaveBeenCalledExactlyOnceWith({ path: "scene", stage: "final" }, api, context)
  const withdrawal = await tools[2].execute({}, api, context)
  expect(JSON.stringify(withdrawal.output)).toContain("unpublished")
  expect(unpublish).toHaveBeenCalledExactlyOnceWith(undefined, api, context)
})

it("returns model-visible project data and rejects target overrides before calling the host", async () => {
  const details = {
    canvasId: "scene",
    revision: 4,
    stage: "final",
    projectPath: "demo",
    tree: "source",
    file: { path: "index.html", content: "<main>Scene</main>" },
  } as const
  const read = vi.fn(async () => details)
  const tool = readProjectTool(read)
  expect(tool).toMatchObject({
    name: "threejs_read_project",
    callers: ["model"],
    executionMode: "sequential",
    replay: "safe",
    parameters: { additionalProperties: false },
  })
  for (const args of [
    { canvasId: "b" },
    { url: "https://example.org" },
    { revision: 0 },
    { offset: -1 },
    { path: "" },
    { tree: "workspace" },
  ])
    expect((await tool.execute(args, api, context)).isError).toBe(true)
  expect(read).not.toHaveBeenCalled()
  const input = { tree: "source", revision: 4, path: "index.html" }
  const result = await tool.execute(input, api, context)
  expect(read).toHaveBeenCalledExactlyOnceWith(input, api, context)
  expect(result.details).toEqual(details)
  expect(result.output).toEqual([{ type: "text", text: JSON.stringify(details) }])
})

it("distinguishes live delivery from a local build or standalone preview", () => {
  const open = openCanvasTool(vi.fn())
  expect(open.description).toContain("including face textures from photos")
  expect(open.description).toContain("private previews or code samples")
  const live = buildProjectTool(true, limits, vi.fn())
  const standalone = buildProjectTool(false, limits, vi.fn())
  expect(live.description).toContain("public live delivery by default")
  expect(live.description).toContain("if the user asks not to publish")
  expect(live.description).toContain("wait for link delivery")
  expect(live.description).toContain("Local HTML and browser tests are not delivery")
  expect(live.description).toContain("stage: final and published: true")
  expect(standalone.description).not.toContain("public live delivery by default")
  expect(standalone.description).not.toContain("threejs_open_canvas")
  expect(standalone.description).toContain("Publication requires creator confirmation")
})

it("does not report a preview or failure as published", async () => {
  const preview = buildProjectTool(false, limits, async () => ({ preview: true }))
  expect(
    JSON.stringify((await preview.execute({ previous: true }, api, context)).output),
  ).toContain("has not been published")
  const denied = buildProjectTool(true, limits, async () => ({ error: "Unavailable" }))
  expect(await denied.execute({ path: "scene" }, api, context)).toMatchObject({
    isError: true,
    output: [{ text: "Unavailable" }],
  })
})

it("accepts the bundled skill examples and exposes the remaining budget to the model", async () => {
  const skill = readFileSync(
    path.join(threejsSkillsPath, "create-threejs-project", "SKILL.md"),
    "utf8",
  )
  const examples = [...skill.matchAll(/\x60(\{"path":[^\x60]+\})\x60/gu)].map((match) =>
    JSON.parse(match[1] ?? ""),
  )
  const tool = buildProjectTool(true, limits, async ({ stage }) =>
    stage === "checkpoint" ? { revision: 1, remainingCheckpoints: 1 } : { revision: 2 },
  )
  const stages = []
  for (const input of examples) {
    const result = await tool.execute(input, api, context)
    const part = result.output?.[0]
    if (part?.type !== "text") throw new Error("Missing response")
    const payload = JSON.parse(part.text.split("\n")[0] ?? "")
    expect(payload).toEqual(result.details)
    stages.push(payload.stage)
    if (payload.stage === "checkpoint")
      expect(payload).toMatchObject({
        published: true,
        nextAction: "continue",
        remainingCheckpoints: 1,
      })
  }
  expect(stages).toEqual(["final", "checkpoint", "final"])
})

it("rejects standalone checkpoints and reports exhaustion without claiming a publication", async () => {
  const host = vi.fn(async () => ({ limit: true as const }))
  const args = { path: "p", stage: "checkpoint" }
  expect((await buildProjectTool(false, limits, host).execute(args, api, context)).isError).toBe(
    true,
  )
  expect(host).not.toHaveBeenCalled()
  expect(await buildProjectTool(true, limits, host).execute(args, api, context)).toMatchObject({
    isError: true,
    details: { error: "checkpoint_limit", remainingCheckpoints: 0, nextAction: "finish_project" },
  })
})

it.each([
  {},
  { stage: "checkpoint" },
  { previous: true, stage: "checkpoint" },
  { previous: true, stage: "final" },
  { path: "p", stage: "draft" },
  { path: "p", canvasId: "x" },
  { path: "" },
  { path: "p", previous: true },
  { previous: false },
  { path: "a".repeat(241) },
])("rejects invalid builds before calling the host: %j", async (args) => {
  const host = vi.fn()
  expect((await buildProjectTool(true, limits, host).execute(args, api, context)).isError).toBe(
    true,
  )
  expect(host).not.toHaveBeenCalled()
})
