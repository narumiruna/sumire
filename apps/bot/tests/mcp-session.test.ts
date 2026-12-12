import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { McpProcessHomes } from "../src/agent/mcp-process-homes.js"
import { createPiFixture, toolResultText } from "./helpers/pi-fixture.js"

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
async function setup(
  exposure = "codemode",
  environment: Record<string, string> = {},
  includePeer = false,
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sumire-mcp-session-"))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const config = path.join(directory, "mcp.json")
  const effects = path.join(directory, "effects.txt")
  const server = {
    command: process.execPath,
    args: [new URL("./fixtures/mcp-server.mjs", import.meta.url).pathname, effects],
    exposure,
    env: { SECRET_KEY: "session-secret", ...environment },
  }
  await writeFile(
    config,
    JSON.stringify({
      mcpServers: {
        fake: server,
        ...(includePeer
          ? { fake_peer: { ...server, env: { ...server.env, MCP_TEST_TOOLS: "echo" } } }
          : {}),
      },
    }),
  )
  const fixture = await createPiFixture({
    botMcpConfigPath: config,
  })
  cleanups.push(() => fixture.cleanup())
  return { fixture, config, effects }
}

describe("MCP through durable sessions", () => {
  it.each(["direct", "codemode"])(
    "keeps %s MCP discovery recoverable after a startup failure",
    async (exposure) => {
      const { fixture } = await setup(exposure)
      const policy = fixture.factory.control.snapshot().policy
      const createHome = vi
        .spyOn(McpProcessHomes.prototype, "create")
        .mockRejectedValueOnce(new Error("Offline fixture startup failure"))
      const session = await fixture.createSession().finally(() => createHome.mockRestore())
      expect(session.nativeTools.some((tool) => tool.name.startsWith("mcp__"))).toBe(false)
      fixture.enqueueAnswer("Discovery can be retried")
      await session.prompt("Find the MCP echo tool")
      const messages = JSON.stringify(fixture.requests[0]?.messages)
      expect(messages).toContain("Additional tools through codemode: none.")
      expect(messages).toContain("The shared bot policy permits MCP server access.")
      expect(messages).toContain(
        "use codemode searchTools/describeNamespace once to retry discovery",
      )
      expect(messages).not.toContain(
        "If the required tool is absent, explain that it is not enabled",
      )

      const result = await fixture.script(
        session,
        `const [echo] = await searchTools("echo", { namespace: "fake", limit: 1 });
        text(echo.name);
        text(await tools[echo.name]({ value: "recovered" }));`,
      )
      expect(result.isError).toBe(false)
      expect(toolResultText(result)).toContain("mcp__fake__echo")
      expect(toolResultText(result)).toContain("recovered")
      expect(session.nativeTools.some((tool) => tool.name === "mcp__fake__echo")).toBe(true)
      expect(JSON.stringify(fixture.requests.at(-1)?.messages)).toContain("mcp__fake__echo")
      expect(fixture.factory.control.snapshot().policy).toEqual(policy)
    },
  )

  it.each([false, true])(
    "keeps direct MCP access distinct from codemode access (startup failure: %s)",
    async (startupFailure) => {
      const { fixture } = await setup("direct")
      const store = fixture.factory.control
      const state = store.snapshot()
      state.policy.tools = state.policy.tools.filter((name) => name !== "codemode")
      store.save(state.policy, state.revision, "7")
      store.applied(state.revision + 1, true)
      const policy = store.snapshot().policy
      expect(store.allowsTool(123, "mcp__fake__echo", "fake")).toBe(true)
      expect(store.allowsTool(123, "codemode")).toBe(false)
      const createHome = startupFailure
        ? vi
            .spyOn(McpProcessHomes.prototype, "create")
            .mockRejectedValueOnce(new Error("Offline fixture startup failure"))
        : undefined
      const session = await fixture.createSession().finally(() => createHome?.mockRestore())
      expect(session.getActiveToolNames()).not.toContain("codemode")
      expect(session.getActiveToolNames().includes("mcp__fake__echo")).toBe(!startupFailure)
      fixture.enqueueAnswer("MCP access checked")
      await session.prompt("Find the MCP echo tool")
      const messages = JSON.stringify(fixture.requests[0]?.messages)
      expect(messages).toContain("The shared bot policy permits MCP server access.")
      expect(messages).toContain("Codemode is not enabled in the shared bot policy.")
      expect(messages).toContain("ask the administrator to check the connection and tool policy")
      expect(messages).not.toContain("use codemode searchTools/describeNamespace once")
      expect(messages).not.toContain(
        "If the required tool is absent, explain that it is not enabled",
      )
      expect(fixture.requests[0]?.tools.some((tool) => tool.function.name === "codemode")).toBe(
        false,
      )

      await session.dispose()
      const reopened = await fixture.createSession()
      expect(await fixture.call(reopened, "mcp__fake__echo", { value: "available" })).toMatchObject(
        {
          isError: false,
        },
      )
      expect(store.snapshot().policy).toEqual(policy)
    },
  )

  it.each(["server", "tool"])(
    "requires both MCP grants after the %s is withdrawn",
    async (withdrawn) => {
      const { fixture } = await setup("direct")
      const store = fixture.factory.control
      const first = await fixture.createSession()
      const name = "mcp__fake__echo"
      const retained = first.nativeTools.find((tool) => tool.name === name)
      if (!retained) throw new Error("Missing fixture MCP tool")
      const { policy, revision } = store.snapshot()
      if (withdrawn === "server") policy.servers = []
      else policy.tools = policy.tools.filter((tool) => tool !== name)
      store.save(policy, revision, "7")
      store.applied(revision + 1, true)
      expect(store.allowsTool(123, name, "fake")).toBe(false)
      await expect(async () =>
        retained.execute("stale", {}, undefined, undefined, undefined as never),
      ).rejects.toThrow()
      const peer = await fixture.createSession(456)
      expect(peer.getActiveToolNames()).not.toContain(name)
      expect(peer.nativeTools.some((tool) => tool.name === name)).toBe(false)
      const result = await fixture.script(
        peer,
        'text((await searchTools("echo", { namespace: "fake" })).map(tool => tool.name));',
      )
      expect(result.isError).toBe(false)
      expect(toolResultText(result)).toContain("[]")
      expect(store.snapshot().policy).toEqual(policy)
    },
  )

  it("discovers MCP tools in separate namespaces and keeps model-only tools out of scripts", async () => {
    const { fixture } = await setup("codemode", {}, true)
    const session = await fixture.createSession()
    expect(session.getActiveToolNames()).toContain("codemode")
    expect(session.getActiveToolNames()).not.toContain("mcp__fake__echo")
    const events: Array<{ type: string; parentToolCallId?: string }> = []
    session.subscribe((event) => events.push(event))
    const result = await fixture.script(
      session,
      `const [echo] = await searchTools("echo", { namespace: "fake", limit: 1 });
      const peers = await searchTools("echo", { namespace: "mcp__fake_peer" });
      const alias = await describeNamespace("fake_peer");
      const current = await describeNamespace("fake");
      text({ echo: echo.name, peers: peers.map(tool => tool.name), alias: alias?.name });
      text(current);
      text(await tools[echo.name]({ returnSecret: true }));`,
    )
    const text = toolResultText(result)
    expect(result.isError, text).toBe(false)
    expect(text).toContain(
      '{"echo":"mcp__fake__echo","peers":["mcp__fake_peer__echo"],"alias":"mcp__fake_peer"}',
    )
    expect(text).toContain('"name":"mcp__fake"')
    expect(text).toContain("Use echo for testing")
    const prompt = JSON.stringify(fixture.requests[0]?.messages)
    expect(prompt).toContain("- mcp__fake_peer: MCP server")
    expect(prompt).not.toContain("declare const tools: { mcp__fake__echo")
    expect(prompt).not.toContain("Use echo for testing")
    expect(text).toContain("structuredContent")
    expect(text).toContain("[redacted]")
    expect(text).not.toContain("session-secret")
    expect(JSON.stringify(session.messages)).not.toContain("session-secret")
    expect(
      events.some((event) => event.type === "tool_execution_end" && event.parentToolCallId),
    ).toBe(true)
    const search = await fixture.script(
      session,
      'text(ALL_TOOLS.filter(t => ["read_image", "update_progress"].includes(t.name)));',
    )
    expect(toolResultText(search)).toContain("[]")
  })

  it("declares direct tools, preserves direct isError and dynamically withdraws declarations", async () => {
    const { fixture } = await setup("direct")
    const session = await fixture.createSession()
    expect(session.getActiveToolNames()).toContain("mcp__fake__echo")
    expect(await fixture.call(session, "mcp__fake__error", {})).toMatchObject({ isError: true })
    await fixture.call(session, "mcp__fake__change_tools", {})
    await vi.waitFor(() => expect(session.getActiveToolNames()).toContain("mcp__fake__new_tool"))
    expect(session.getActiveToolNames()).not.toContain("mcp__fake__echo")
    const result = await fixture.script(
      session,
      'text(await searchTools("new_tool", { namespace: "fake" }));',
    )
    expect(toolResultText(result)).toContain("mcp__fake__new_tool")
    expect(toolResultText(result)).not.toContain("mcp__fake__echo")
    await fixture.call(session, "mcp__fake__change_tools", { names: [] })
    await vi.waitFor(() =>
      expect(session.getActiveToolNames()).not.toContain("mcp__fake__new_tool"),
    )
    const empty = await fixture.script(session, 'text(typeof await describeNamespace("fake"));')
    expect(toolResultText(empty)).toContain("undefined")
    expect(JSON.stringify(fixture.requests)).not.toContain("session-secret")
  })

  it("rejects a retained codemode handle after a same-name raw replacement", async () => {
    const { fixture, effects } = await setup("direct", { MCP_TEST_TOOLS: "a-b,change_tools" })
    const session = await fixture.createSession()
    const gate = path.join(path.dirname(effects), "registry-ready")
    const command = `while [ ! -f '${gate.replaceAll("'", "'\\''")}' ]; do sleep 0.01; done`
    const running = fixture.script(
      session,
      `const old = tools.mcp__fake__a_b; await tools.mcp__fake__change_tools({ names: ["a_b", "change_tools", "ready"] }); await tools.bash(${JSON.stringify({ command })}); try { await old({}); text("unexpected success"); } catch (error) { text(error.message); }`,
    )
    let result: Awaited<typeof running>
    try {
      await vi.waitFor(() => expect(session.getActiveToolNames()).toContain("mcp__fake__ready"), {
        timeout: 5000,
      })
      await writeFile(gate, "ready")
      result = await running
    } finally {
      await writeFile(gate, "ready")
      await running.catch(() => {})
    }
    expect(toolResultText(result)).toContain("Tool selection is stale")
    await expect(readFile(effects, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    const fresh = await fixture.script(session, "text(await tools.mcp__fake__a_b({}));")
    expect(fresh).toMatchObject({ isError: false })
    expect(await readFile(effects, "utf8")).toBe("replacement\n")
  })

  it("keeps MCP resources unavailable and respects hidden exposure", async () => {
    const { fixture } = await setup("hidden")
    const session = await fixture.createSession()
    const result = await fixture.script(
      session,
      `return {
        tools: await searchTools("echo", { namespace: "fake" }),
        namespace: typeof await describeNamespace("fake"),
        resources: ALL_TOOLS.filter(tool => tool.name.includes("mcp_resource"))
      };`,
    )
    expect(toolResultText(result)).toContain('{"tools":[],"namespace":"undefined","resources":[]}')
    expect(session.getActiveToolNames().some((name) => name.startsWith("mcp__"))).toBe(false)
  })

  it("keeps chat registries and process homes isolated", async () => {
    const { fixture } = await setup("direct")
    const first = await fixture.createSession(123)
    const second = await fixture.createSession(456)
    await fixture.call(first, "mcp__fake__change_tools", {})
    await vi.waitFor(() => expect(first.getActiveToolNames()).not.toContain("mcp__fake__echo"))
    expect(second.getActiveToolNames()).toContain("mcp__fake__echo")
    await first.dispose()
    expect(await fixture.call(second, "mcp__fake__echo", {})).toMatchObject({ isError: false })
  })

  it.each([
    ["direct", "SIGKILL"],
    ["codemode", "SIGKILL"],
    ["direct", "SIGTERM"],
    ["codemode", "SIGTERM"],
  ] as const)(
    "does not replay an interrupted %s MCP side effect after %s",
    async (exposure, signal) => {
      const { fixture, config, effects } = await setup(exposure)
      const child = spawn(
        process.execPath,
        [
          "--import",
          "tsx",
          new URL("./fixtures/durable-crash.mjs", import.meta.url).pathname,
          fixture.root,
          fixture.endpoint,
          config,
        ],
        { stdio: "pipe" },
      )
      let stderr = ""
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString()
      })
      const exited = once(child, "exit")
      fixture.enqueue(
        exposure === "direct" ? "mcp__fake__hold" : "codemode",
        exposure === "direct" ? {} : { code: "await tools.mcp__fake__hold({});" },
      )
      try {
        await vi.waitFor(
          async () => {
            expect(child.exitCode, stderr).toBeNull()
            expect(await readFile(effects, "utf8")).toBe("called\n")
          },
          { timeout: 10_000 },
        )
        const mcpDirectory = path.join(fixture.settings.botSessionLogDir, "123", "durable", "mcp")
        const oldHomes = (await readdir(mcpDirectory)).filter((name) => name.startsWith("process-"))
        expect(oldHomes).toHaveLength(1)
        const results = path.join(mcpDirectory, "results")
        await mkdir(results, { recursive: true })
        await writeFile(path.join(results, "preserved.txt"), "preserved result")
        child.kill(signal)
        await exited
        if (signal === "SIGTERM") expect(child.exitCode, stderr).toBe(0)
        const session = await fixture.createSession()
        const homes = (await readdir(mcpDirectory)).filter((name) => name.startsWith("process-"))
        expect(homes).toHaveLength(1)
        expect(homes).not.toContain(oldHomes[0])
        expect(await readFile(path.join(results, "preserved.txt"), "utf8")).toBe("preserved result")
        const delivered = vi.fn(async () => {})
        await session.recoverPending(delivered)
        expect(delivered).toHaveBeenCalledOnce()
        expect(await readFile(effects, "utf8")).toBe("called\n")
        expect(JSON.stringify(session.messages)).toMatch(/interrupted|Interrupted/)
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
        await exited
      }
    },
    // Allow child startup, shutdown, and durable recovery under full-suite load.
    30_000,
  )
})
