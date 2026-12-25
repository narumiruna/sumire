import { initialPolicy, policySchema, validateReferences } from "@narumitw/sumire-policy"
import { expect, type Page, test } from "@playwright/test"
import type { Inventory } from "../src/api.js"
import {
  closeConnectionEditor,
  navigate,
  openConnectionEditor,
  openDisclosure,
} from "./admin-fixture.js"

async function setup(page: Page, options: { actor?: string; inventory?: Inventory } = {}) {
  const initial = initialPolicy()
  initial.tools = ["read", "bash", "mcp__fixture__read"]
  initial.servers = ["fixture"]
  initial.privateUsers = [42, 43]
  initial.pausedChatIds = [43]
  let saved = structuredClone(initial)
  let revision = 1
  const inventory: Inventory = options.inventory ?? {
    builtInTools: ["read", "bash", "write"],
    tools: ["read", "bash", "write"],
    providers: [],
    mcp: [
      {
        name: "fixture",
        connection: "not tested",
        tools: ["mcp__fixture__read"],
        enabled: true,
        env: {},
        headers: {},
      },
    ],
  }
  const writes: string[] = []
  await page.route("**/api/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() !== "GET") writes.push(path)
    if (path === "/api/session")
      return route.fulfill({ json: { actor: options.actor ?? "42", csrf: "fixture" } })
    if (path === "/api/settings") {
      if (request.method() === "PUT") {
        const next = policySchema.parse(request.postDataJSON().policy)
        try {
          validateReferences(next)
        } catch (error) {
          return route.fulfill({ status: 400, json: { error: String(error) } })
        }
        saved = next
        revision++
      }
      return route.fulfill({
        json: { policy: saved, revision, applied: revision, status: "applied" },
      })
    }
    if (path === "/api/inventory") return route.fulfill({ json: inventory })
    if (path === "/api/chats")
      return route.fulfill({
        json: [
          { id: 42, name: "Active chat", type: "private" },
          { id: 43, name: "Paused chat", type: "private" },
        ],
      })
    if (path === "/api/mcp/fixture/discover") {
      inventory.mcp[0]?.tools.push("mcp__fixture__new")
      return route.fulfill({ json: {} })
    }
    if (path === "/api/mcp/draft") {
      revision++
      return route.fulfill({ json: {} })
    }
    return route.fulfill({ json: [] })
  })
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "Chats", exact: true })).toBeVisible()
  return { initial, writes, saved: () => saved }
}

async function savePolicy(page: Page) {
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  await page.getByRole("button", { name: "Save changes", exact: true }).click()
}

for (const width of [1440, 390]) {
  test(`one keyboard-accessible shared permission per name at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    const state = await setup(page)
    await navigate(page, "Tool permissions")
    await expect(
      page.getByRole("heading", { name: "Shared permissions", exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole("button", { name: /Edit global limits|Shared defaults|Selected chat/ }),
    ).toHaveCount(0)
    await expect(page.getByRole("checkbox", { name: /Default chat|Globally allow/ })).toHaveCount(0)
    await expect(
      page.getByText("New tools are denied until explicitly approved.", { exact: false }),
    ).toHaveCount(0)
    await openDisclosure(page, "Permission rules")
    await expect(
      page.getByText(/MCP discovery records published names without granting permissions/),
    ).toBeVisible()
    const summary = page.locator(".permission-summary")
    await expect(summary).toContainText("3 tools · 1 server")
    await expect(summary).not.toContainText("Draft permissions")
    const builtIn = page.getByRole("region", { name: "Built-in tools", exact: true })
    await expect(builtIn.getByRole("checkbox")).toHaveCount(3)
    const write = builtIn.getByRole("checkbox", { name: "Allow tool write", exact: true })
    await expect(write).toBeEnabled()
    await expect(write).not.toBeChecked()
    await expect(write).toHaveAccessibleDescription("Not selected")
    await write.focus()
    await page.keyboard.press("Space")
    await expect(write).toBeChecked()
    await expect(write).toHaveAccessibleDescription("Allowed")
    await expect(write).toBeFocused()
    await expect
      .poll(() =>
        write.evaluate((button) => {
          const rect = button.getBoundingClientRect()
          return button.contains(
            document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
          )
        }),
      )
      .toBe(true)
    await expect(summary).toContainText("Draft permissions")
    await expect(summary).toContainText("4 tools · 1 server")
    await expect(summary).toContainText("3 tools · 1 server")
    await page.screenshot({ path: testInfo.outputPath(`permissions-${width}.png`), fullPage: true })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await navigate(page, "Skills")
    await navigate(page, "Tool permissions")
    await expect(write).toBeChecked()
    expect(state.saved()).toEqual(state.initial)
    expect(state.writes).toEqual([])
    await savePolicy(page)
    await expect(page.getByText("Settings saved and applied.", { exact: true })).toBeVisible()
    expect(state.saved()).toEqual({ ...state.initial, tools: [...state.initial.tools, "write"] })
    expect(state.writes).toEqual(["/api/settings"])
  })
}

for (const width of [1440, 390]) {
  test(`imagegen capability diagnostics remain separate from shared permissions at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const inventory: Inventory = {
      tools: ["read", "bash", "generate_image"],
      builtInTools: ["read", "bash", "generate_image"],
      providers: [],
      mcp: [],
      toolAvailability: {
        generate_image: {
          available: false,
          reason: "Requires compatible openai-codex OAuth. Check Model providers.",
        },
      },
    }
    const state = await setup(page, { inventory })
    await navigate(page, "Tool permissions")
    if (
      (await page
        .getByRole("button", { name: "Built-in tools · 3 tools", exact: true })
        .getAttribute("aria-expanded")) === "false"
    )
      await page.getByRole("button", { name: "Built-in tools · 3 tools", exact: true }).click()
    const row = page
      .getByRole("listitem")
      .filter({ has: page.getByText("generate_image", { exact: true }) })
    await expect(row.getByText("Capability unavailable", { exact: true })).toBeVisible()
    await expect(row.getByText(/Requires compatible openai-codex OAuth/)).toBeVisible()
    const permission = row.getByRole("checkbox", { name: "Allow tool generate_image", exact: true })
    await expect(row.getByRole("checkbox")).toHaveCount(1)
    await expect(permission).not.toBeChecked()
    expect(state.writes).toEqual([])
    await permission.check()
    await expect(permission).toHaveAccessibleDescription("Allowed")
    await savePolicy(page)
    await expect(page.getByText("Settings saved and applied.", { exact: true })).toBeVisible()
    expect(state.saved()).toEqual({
      ...state.initial,
      tools: [...state.initial.tools, "generate_image"],
    })
    await expect(row.getByText("Capability unavailable", { exact: true })).toBeVisible()
    inventory.toolAvailability = {
      generate_image: {
        available: true,
        reason: "Codex OAuth is configured; experimental image access is not verified.",
      },
    }
    await page.reload()
    await expect(row.getByText("Capability configured", { exact: true })).toBeVisible()
    await expect(row.getByText(/experimental image access is not verified/)).toBeVisible()
    await expect(permission).toBeChecked()
    expect(state.writes).toEqual(["/api/settings"])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

for (const width of [1440, 390]) {
  test(`MCP tool groups collapse without changing permissions at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const state = await setup(page)
    await navigate(page, "Tool permissions")
    const summary = page.getByRole("button", { name: "MCP: fixture · 1 tool", exact: true })
    const tool = page.getByRole("checkbox", {
      name: "Allow tool mcp__fixture__read",
      exact: true,
    })
    await expect(summary).toBeVisible()
    await expect(tool).not.toBeVisible()
    await expect(page.getByRole("checkbox", { name: "Allow tool read", exact: true })).toBeVisible()
    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await summary.focus()
    await page.keyboard.press("Enter")
    await expect(tool).toBeVisible()
    await expect(tool).toBeChecked()
    await tool.uncheck()
    await summary.click()
    await expect(tool).not.toBeVisible()
    await summary.click()
    await expect(tool).not.toBeChecked()
    await expect(
      page.getByRole("checkbox", { name: "Allow server fixture", exact: true }),
    ).toBeChecked()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(state.writes).toEqual([])
    await savePolicy(page)
    await expect(page.getByText("Settings saved and applied.", { exact: true })).toBeVisible()
    expect(state.saved()).toEqual({ ...state.initial, tools: ["read", "bash"] })
  })
}

test("explains native shell access without granting file tools", async ({ page }) => {
  const tools = ["read", "write", "edit", "bash", "just_bash"]
  const state = await setup(page, {
    inventory: { tools, builtInTools: tools, providers: [], mcp: [] },
  })
  await navigate(page, "Tool permissions")
  const warning = page.getByLabel("Coding tool access", { exact: true })
  await expect(warning).toBeVisible()
  await expect(warning).toContainText(
    "Even without file tool permissions, just_bash can read and write the workspace",
  )
  await expect(warning).toContainText("Unlike QEMU, native has no VM isolation")
  await expect(warning).toContainText("anyone in an active chat can run host commands directly")
  const allow = (name: string) =>
    page.getByRole("checkbox", { name: `Allow tool ${name}`, exact: true })
  await allow("read").uncheck()
  await allow("bash").uncheck()
  await expect(allow("just_bash")).not.toBeChecked()
  await allow("just_bash").check()
  for (const name of ["read", "write", "edit", "bash"]) {
    await expect(allow(name)).not.toBeChecked()
  }
  expect(state.saved()).toEqual(state.initial)
  expect(state.writes).toEqual([])
})

test("revoking a shared tool applies to all active chats and never resumes paused chats", async ({
  page,
}) => {
  const state = await setup(page)
  await navigate(page, "Tool permissions")
  const read = page.getByRole("checkbox", { name: "Allow tool read", exact: true })
  await read.uncheck()
  await expect(read).toHaveAccessibleDescription("Not selected")
  await expect(page.getByRole("region", { name: "Retained permission conflicts" })).toHaveCount(0)
  await navigate(page, "Chats")
  await expect(page.getByRole("button", { name: "Resume ID 43" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Pause ID 42" })).toBeVisible()
  await expect(page.getByRole("group", { name: "Authorized tools" })).toHaveCount(0)
  await navigate(page, "Tool permissions")
  await expect(read).not.toBeChecked()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  const review = page.getByRole("alertdialog")
  await expect(review).toContainText("Authorized tools: 0 added, 1 removed")
  await expect(review).toContainText("applies to all active chats")
  await expect(review).not.toContainText("shared defaults")
  expect(state.saved()).toEqual(state.initial)
  expect(state.writes).toEqual([])
  await review.getByRole("button", { name: "Save changes", exact: true }).click()
  await expect(page.getByText("Settings saved and applied.", { exact: true })).toBeVisible()
  expect(state.saved()).toEqual({ ...state.initial, tools: ["bash", "mcp__fixture__read"] })
  await page.reload()
  await expect(read).not.toBeChecked()
})

test("MCP connectivity, server gates, new tools, and manual approvals keep separate save boundaries", async ({
  page,
}) => {
  const state = await setup(page)
  await navigate(page, "MCP connections")
  await openConnectionEditor(page)
  await expect(
    page.getByRole("checkbox", { name: /Allow tool|Allow server|Default chat permission/ }),
  ).toHaveCount(0)
  await openDisclosure(page, "Connection permissions and discovery")
  await expect(
    page.getByText(/Connection configuration and enabled state do not grant execution permission/),
  ).toBeVisible()
  expect(state.writes).toEqual([])
  await closeConnectionEditor(page)
  await page.getByRole("button", { name: "Test and discover fixture", exact: true }).click()
  await page
    .getByRole("button", { name: "Manage tool and MCP server permissions", exact: true })
    .click()
  await page.getByRole("button", { name: "MCP: fixture · 2 tools", exact: true }).click()
  const discovered = page.getByRole("checkbox", {
    name: "Allow tool mcp__fixture__new",
    exact: true,
  })
  await expect(discovered).not.toBeChecked()
  expect(state.saved()).toEqual(state.initial)
  await discovered.check()
  const server = page.getByRole("checkbox", { name: "Allow server fixture", exact: true })
  await server.uncheck()
  const tool = page.getByRole("checkbox", { name: "Allow tool mcp__fixture__read", exact: true })
  await expect(tool).toBeChecked()
  await expect(discovered).toBeChecked()
  await expect(tool).toHaveAccessibleDescription(/Server gate blocked/)
  await expect(discovered).toHaveAccessibleDescription(/Server gate blocked/)
  await server.check()
  await expect(discovered).toHaveAccessibleDescription("Allowed")
  await openDisclosure(page, "Approve an exact tool name")
  await page
    .getByLabel("Additional approved tool name", { exact: true })
    .fill("mcp__offline__manual")
  await navigate(page, "MCP connections")
  await openConnectionEditor(page)
  await page.getByLabel("MCP server name", { exact: true }).fill("draft")
  await navigate(page, "Tool permissions")
  await expect(page.getByLabel("Additional approved tool name", { exact: true })).toHaveValue(
    "mcp__offline__manual",
  )
  await page.getByRole("button", { name: "Add tool to pending approval", exact: true }).click()
  await page.getByRole("button", { name: "Unknown source · 1 tool", exact: true }).click()
  await expect(
    page.getByRole("checkbox", { name: "Allow tool mcp__offline__manual", exact: true }),
  ).toBeChecked()
  await expect(page.getByText("Not in inventory", { exact: true })).toBeVisible()
  expect(state.saved()).toEqual(state.initial)
  await savePolicy(page)
  await expect(page.getByText("Saved revision applied.", { exact: true })).toBeVisible()
  expect(state.saved()).toEqual({
    ...state.initial,
    tools: [...state.initial.tools, "mcp__fixture__new", "mcp__offline__manual"],
  })
  expect(state.writes).toEqual(["/api/mcp/fixture/discover", "/api/settings"])
  await navigate(page, "MCP connections")
  await openConnectionEditor(page)
  await expect(page.getByLabel("MCP server name", { exact: true })).toHaveValue("draft")
  await page.getByRole("button", { name: "Save connection", exact: true }).click()
  await expect(page.getByRole("button", { name: "Discard MCP draft", exact: true })).toHaveCount(0)
  expect(state.writes).toEqual(["/api/mcp/fixture/discover", "/api/settings", "/api/mcp/draft"])
})

test("bulk expansion persists per user and new groups start collapsed", async ({ page }) => {
  const state = await setup(page)
  await navigate(page, "Tool permissions")
  const builtin = page.getByRole("button", { name: "Built-in tools · 3 tools", exact: true })
  const fixture = page.getByRole("button", { name: "MCP: fixture · 1 tool", exact: true })
  await page.getByRole("button", { name: "Expand all", exact: true }).click()
  await expect(builtin).toHaveAttribute("aria-expanded", "true")
  await expect(fixture).toHaveAttribute("aria-expanded", "true")
  await page.reload()
  await expect(builtin).toHaveAttribute("aria-expanded", "true")
  await fixture.click()
  await page.reload()
  await expect(builtin).toHaveAttribute("aria-expanded", "true")
  await expect(fixture).toHaveAttribute("aria-expanded", "false")
  await page.getByRole("button", { name: "Collapse all", exact: true }).click()
  await page.reload()
  await expect(builtin).toHaveAttribute("aria-expanded", "false")
  await page.getByRole("button", { name: "Expand all", exact: true }).click()
  expect(state.writes).toEqual([])

  await setup(page, { actor: "43" })
  await navigate(page, "Tool permissions")
  await expect(builtin).toHaveAttribute("aria-expanded", "true")
  await expect(fixture).toHaveAttribute("aria-expanded", "false")

  await setup(page, {
    inventory: {
      tools: ["read", "bash", "write", "unattributed"],
      builtInTools: ["read", "bash", "write"],
      providers: [],
      mcp: [
        {
          name: "fixture",
          tools: ["mcp__fixture__read"],
          connection: "not tested",
          env: {},
          headers: {},
        },
        {
          name: "new-server",
          tools: ["plain-name"],
          connection: "not tested",
          env: {},
          headers: {},
        },
      ],
    },
  })
  await navigate(page, "Tool permissions")
  await expect(builtin).toHaveAttribute("aria-expanded", "true")
  await expect(fixture).toHaveAttribute("aria-expanded", "true")
  await expect(
    page.getByRole("button", { name: "MCP: new-server · 1 tool", exact: true }),
  ).toHaveAttribute("aria-expanded", "false")
  await expect(
    page.getByRole("button", { name: "Unknown source · 1 tool", exact: true }),
  ).toHaveAttribute("aria-expanded", "false")
})

test("groups each MCP gate with its tools and keeps zero-tool servers visible", async ({
  page,
}) => {
  const polymarket = ["polymarket_discovery_query", "polymarket_handle"]
  const scenes = ["threejs_open_canvas", "threejs_build_project", "threejs_unpublish_scene"]
  const builtInTools = ["read", "bash", ...polymarket, ...scenes]
  const fresh = {
    name: "fresh",
    tools: ["mcp__fresh__read"],
    connection: "not tested",
    enabled: true,
    env: {},
    headers: {},
  }
  const state = await setup(page, {
    inventory: {
      tools: builtInTools,
      builtInTools,
      builtInToolGroups: { polymarket, "three-scenes": scenes },
      providers: [],
      mcp: [fresh, { ...fresh, name: "paused", enabled: false, tools: [] }],
    },
  })
  await navigate(page, "Tool permissions")
  const polymarketGroup = page.getByRole("region", { name: "Polymarket", exact: true })
  const scenesGroup = page.getByRole("region", { name: "Three.js scenes", exact: true })
  const scenesToggle = scenesGroup.getByRole("button", { name: "Three.js scenes · 3 tools" })
  await expect(polymarketGroup.getByRole("button", { name: "Polymarket · 2 tools" })).toBeVisible()
  await expect(scenesToggle).toHaveAttribute("aria-expanded", "false")
  await scenesToggle.click()
  for (const name of scenes) {
    await expect(scenesGroup.getByRole("checkbox", { name: `Allow tool ${name}` })).toBeVisible()
  }
  const gates = page.getByRole("region", { name: "MCP server permissions", exact: true })
  const group = (name: string) => gates.getByRole("region", { name: `MCP: ${name}`, exact: true })
  const freshToggle = group("fresh").getByRole("button", { name: "MCP: fresh · 1 tool" })
  await expect(freshToggle).toHaveAttribute("aria-expanded", "false")
  await freshToggle.click()
  const freshRows = group("fresh").getByRole("listitem")
  await expect(freshRows).toHaveCount(2)
  await expect(freshRows.first()).toContainText("Server permission")
  await expect(freshRows.last()).toContainText("mcp__fresh__read")
  await expect(
    page
      .getByRole("region", { name: "Individual tool permissions" })
      .getByText("mcp__fresh__read", { exact: true }),
  ).toHaveCount(0)

  for (const [name, status] of [
    ["paused", "Connection disabled"],
    ["fixture", "Not in inventory"],
  ] as const) {
    await expect(group(name).getByText(status, { exact: true })).toBeVisible()
    await group(name)
      .getByRole("button", { name: `MCP: ${name} · 0 tools` })
      .click()
    await expect(group(name).getByRole("listitem")).toHaveCount(1)
    await expect(group(name).getByRole("checkbox", { name: `Allow server ${name}` })).toBeVisible()
  }
  await expect(gates.getByRole("checkbox", { name: "Allow server fixture" })).toBeChecked()

  const search = page.getByRole("textbox", { name: "Search tools and servers" })
  await search.fill("Three.js")
  await expect(scenesGroup.getByRole("listitem")).toHaveCount(3)
  await expect(polymarketGroup).not.toBeVisible()
  await search.fill("MCP: fresh")
  await expect(freshRows).toHaveCount(2)
  await expect(group("fresh").getByRole("button", { name: "Allow group" })).toHaveCount(0)
  await expect(group("paused")).not.toBeVisible()
  await search.fill("mcp__fresh__read")
  await expect(freshRows).toHaveCount(1)
  await expect(freshRows.first()).toContainText("mcp__fresh__read")
  await search.clear()
  await expect(scenesToggle).toHaveAttribute("aria-expanded", "true")
  expect(state.writes).toEqual([])
})

test("selects or clears an entire MCP group without changing unrelated permissions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 })
  const known = "mcp__fixture__read"
  const other = "mcp__fixture__new"
  const server = {
    name: "fixture",
    tools: [known, other],
    connection: "not tested",
    env: {},
    headers: {},
  }
  const state = await setup(page, {
    inventory: {
      tools: ["read", "bash", known, other],
      builtInTools: ["read", "bash"],
      providers: [],
      mcp: [server],
    },
  })
  await navigate(page, "Tool permissions")
  const group = page.getByRole("region", { name: "MCP: fixture", exact: true })
  await group.getByRole("button", { name: "MCP: fixture · 2 tools", exact: true }).click()
  const gate = group.getByRole("checkbox", { name: "Allow server fixture" })
  const tool = group.getByRole("checkbox", { name: `Allow tool ${known}` })
  const denied = group.getByRole("checkbox", { name: `Allow tool ${other}` })
  const allowGroup = group.getByRole("button", { name: "Allow group", exact: true })
  const removeGroup = group.getByRole("button", { name: "Clear group", exact: true })
  await expect(group.getByRole("checkbox")).toHaveCount(3)
  await expect(denied).not.toBeChecked()
  await expect(gate).toBeChecked()
  await expect(tool).toBeChecked()
  await allowGroup.click()
  await expect(allowGroup).toBeDisabled()
  await expect(denied).toBeChecked()
  await expect(tool).toBeChecked()
  await expect(gate).toBeChecked()
  await removeGroup.click()
  await expect(removeGroup).toBeDisabled()
  await expect(gate).not.toBeChecked()
  await expect(tool).not.toBeChecked()
  await expect(denied).not.toBeChecked()
  await allowGroup.click()
  await expect(gate).toBeChecked()
  await expect(tool).toBeChecked()
  await expect(denied).toBeChecked()
  await removeGroup.click()
  await expect(page.getByRole("checkbox", { name: "Allow tool read", exact: true })).toBeChecked()
  expect(state.writes).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await savePolicy(page)
  await expect(page.getByText("Settings saved and applied.", { exact: true })).toBeVisible()
  expect(state.saved()).toEqual({ ...state.initial, tools: ["read", "bash"], servers: [] })
})

test("duplicate tool names appear under both metadata servers and share existing name-based permissions", async ({
  page,
}) => {
  const inventory: Inventory = {
    tools: ["read", "bash", "write", "unattributed"],
    builtInTools: ["read", "bash", "write"],
    providers: [],
    mcp: [
      {
        name: "fixture",
        tools: ["mcp__fixture__read"],
        connection: "not tested",
        env: {},
        headers: {},
      },
      {
        name: "other",
        tools: ["mcp__fixture__read"],
        connection: "not tested",
        env: {},
        headers: {},
      },
    ],
  }
  await setup(page, { inventory })
  await navigate(page, "Tool permissions")
  await page.getByRole("button", { name: "Expand all", exact: true }).click()
  const first = page.getByRole("region", { name: "MCP: fixture", exact: true })
  const second = page.getByRole("region", { name: "MCP: other", exact: true })
  const permission = { name: "Allow tool mcp__fixture__read", exact: true }
  await expect(first.getByRole("checkbox", permission)).toHaveAccessibleDescription("Allowed")
  await expect(second.getByRole("checkbox", permission)).toHaveAccessibleDescription(
    /Server gate blocked.*other/,
  )
  await expect(first.getByRole("checkbox", permission)).toBeChecked()
  await expect(second.getByRole("checkbox", permission)).toBeChecked()
  await first.getByRole("checkbox", permission).uncheck()
  await expect(second.getByRole("checkbox", permission)).not.toBeChecked()
  await expect(page.getByRole("region", { name: "Permission editing scope" })).toContainText(
    "1 pending policy change",
  )
  await page.getByRole("button", { name: "Collapse all", exact: true }).click()
  await page.getByRole("button", { name: "Expand all", exact: true }).click()
  await expect(first.getByRole("checkbox", permission)).not.toBeChecked()
  await expect(second.getByRole("checkbox", permission)).not.toBeChecked()
  await expect(
    page
      .getByRole("region", { name: "Unknown source", exact: true })
      .getByText("unattributed", { exact: true }),
  ).toBeVisible()
})

test("unavailable or malformed local storage does not block expansion", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("sumire:tool-permissions:expanded:v1:42", "{invalid")
    Storage.prototype.setItem = () => {
      throw new Error("Storage disabled")
    }
  })
  const state = await setup(page)
  await navigate(page, "Tool permissions")
  const group = page.getByRole("button", { name: "MCP: fixture · 1 tool", exact: true })
  await expect(group).toHaveAttribute("aria-expanded", "false")
  await group.click()
  await expect(group).toHaveAttribute("aria-expanded", "true")
  await page.getByRole("button", { name: "Collapse all", exact: true }).click()
  await expect(group).toHaveAttribute("aria-expanded", "false")
  expect(state.writes).toEqual([])
})

test("legacy links open canonical permissions without policy changes or remote tests", async ({
  page,
}) => {
  const state = await setup(page)
  await page.goto("/?section=Tools+%2F+MCP&chat=42")
  await expect(page.getByRole("heading", { name: "Tool permissions", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Manage MCP servers", exact: true }).click()
  await expect(page.getByRole("heading", { name: "MCP servers", exact: true })).toBeVisible()
  await navigate(page, "Tool permissions")
  await page.goBack()
  await expect(page.getByRole("heading", { name: "MCP servers", exact: true })).toBeVisible()
  expect(state.writes).toEqual([])
})
