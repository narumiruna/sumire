import type { Inventory, McpObservation } from "@narumitw/sumire-contracts"
import { expect, type Locator, type Page, test } from "@playwright/test"
import { inventory as baseline, basePolicy, sectionLabel } from "./admin-fixture.js"

function connection(
  name: string,
  observation?: McpObservation,
  tools: string[] = [],
): Inventory["mcp"][number] {
  return {
    name,
    observation,
    tools,
    connection: "connected",
    enabled: true,
    fields: ["command", "env"],
    env: { TOKEN: null },
    headers: {},
  }
}

async function setup(
  page: Page,
  servers: Inventory["mcp"],
  probe: "success" | "failure" | "lost" = "success",
) {
  const inventory = { ...structuredClone(baseline), mcp: servers }
  const saved = structuredClone(basePolicy)
  const writes: { path: string; data: unknown }[] = []
  let release: (() => void) | undefined
  await page.route("**/api/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() !== "GET") writes.push({ path, data: request.postDataJSON() })
    if (path.endsWith("/discover")) {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      if (probe === "lost") return route.abort("failed")
      const server = servers[0]
      if (server) {
        server.observation =
          probe === "failure"
            ? { state: "failed", revision: 1, completedAt: 2000, reason: "listing" }
            : { state: "succeeded", revision: 1, completedAt: 2000 }
        server.tools = probe === "success" ? ["mcp__fixture__new"] : []
      }
      return route.fulfill({ json: {} })
    }
    if (path === "/api/mcp/fixture" && request.method() === "PUT")
      return route.fulfill({ json: {} })
    const data: Record<string, unknown> = {
      "/api/session": { actor: "42", csrf: "fixture" },
      "/api/settings": { revision: 1, applied: 1, epoch: 1, status: "applied", policy: saved },
      "/api/inventory": {
        ...inventory,
        tools: [
          ...new Set([...inventory.builtInTools, ...servers.flatMap((server) => server.tools)]),
        ],
      },
      "/api/chats": [],
      "/api/imports": [],
      "/api/audit": [],
      "/api/runtime-config": {
        revision: 1,
        applied: 1,
        status: "applied",
        secretStatus: "ready",
        entries: [],
      },
    }
    return route.fulfill({ json: data[path] ?? [] })
  })
  await page.goto("/")
  await page.getByRole("link", { name: sectionLabel("MCP connections"), exact: true }).click()
  await expect(page.getByRole("heading", { name: "Saved connections", exact: true })).toBeVisible()
  return {
    saved,
    writes,
    release: async () => {
      await expect.poll(() => Boolean(release)).toBe(true)
      release?.()
    },
  }
}

function testStatus(row: Locator) {
  return row.getByText("Connection test", { exact: true }).locator("..").locator("dd .status-label")
}

test("the permission grid separates saved gates from draft edits at wide and narrow sizes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const longName = "disabled-server-".repeat(4)
  const state = await setup(page, [
    connection("browser", { state: "untested" }),
    connection("drive", { state: "untested" }),
    { ...connection(longName), enabled: false },
  ])
  state.saved.servers = ["browser"]
  await page.reload()
  const row = (name: string) =>
    page.getByRole("region", { name: `${name} connection`, exact: true })
  const grid = (name: string) => row(name).locator(".mcp-permission-grid")
  for (const name of ["browser", "drive"]) {
    await expect(grid(name).locator("dt")).toHaveText([
      "MCP server name",
      "Connection",
      "Connection test",
      "Saved permission",
    ])
    await expect(grid(name).locator(".status-label")).toHaveText([
      "Enabled",
      "Not tested",
      name === "browser" ? "Server allowed" : "Server not allowed",
    ])
    await expect(row(name).locator("details[open]")).toHaveCount(0)
  }
  const columns = (name: string) =>
    grid(name)
      .locator("dd")
      .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().left))
  const positions = await columns("browser")
  expect(new Set(positions).size).toBe(4)
  expect(await columns("drive")).toEqual(positions)
  await expect(grid(longName).getByText("Disabled", { exact: true })).toBeVisible()
  await expect(row(longName).getByRole("button", { name: /Test and discover/ })).toBeDisabled()

  await page.getByRole("button", { name: "Manage tool and MCP server permissions" }).click()
  await page.getByRole("button", { name: "Expand all", exact: true }).click()
  await page.getByRole("checkbox", { name: "Allow server browser", exact: true }).uncheck()
  await page.getByRole("checkbox", { name: "Allow server drive", exact: true }).check()
  await page.getByRole("button", { name: "Manage MCP servers", exact: true }).click()
  await expect(grid("browser").locator(".status-label")).toHaveText([
    "Enabled",
    "Not tested",
    "Server allowed",
    "Draft: Revoke permission",
  ])
  await expect(grid("drive").locator(".status-label")).toHaveText([
    "Enabled",
    "Not tested",
    "Server not allowed",
    "Draft: Allow server",
  ])
  await expect(grid(longName)).not.toContainText("Draft:")
  await expect(row("drive").getByRole("button", { name: /Test and discover/ })).toBeDisabled()
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(grid("drive").getByText("Server not allowed", { exact: true })).toBeVisible()
    await expect(grid("drive").getByText("Draft: Allow server", { exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  expect(state.saved.servers).toEqual(["browser"])
  expect(state.writes).toEqual([])
})

test("MCP rows distinguish unknown, untested, checking, successful zero, published names, and failure", async ({
  page,
}) => {
  const state = await setup(page, [
    connection("legacy-empty"),
    connection("legacy-names", undefined, ["unverified-name"]),
    connection("untested", { state: "untested" }),
    connection("checking", { state: "checking", revision: 1, startedAt: 1000 }),
    connection("zero", { state: "succeeded", revision: 1, completedAt: 2000 }),
    connection("published", { state: "succeeded", revision: 1, completedAt: 2000 }, [
      "mcp__published__read",
    ]),
    connection("failed", { state: "failed", revision: 1, completedAt: 2000, reason: "transport" }),
    connection("stale", { state: "succeeded", revision: 0, completedAt: 1000 }),
  ])
  for (const [name, result] of [
    ["legacy-empty", "Unknown"],
    ["legacy-names", "Unknown"],
    ["failed", "Failed"],
    ["checking", "Checking"],
    ["untested", "Not tested"],
    ["stale", "Not tested"],
  ] as const) {
    const row = page.getByRole("region", { name: `${name} connection`, exact: true })
    await expect(testStatus(row)).toHaveText(result)
    await expect(row.getByText("Published tool names: Unknown", { exact: true })).toBeVisible()
  }
  const zero = page.getByRole("region", { name: "zero connection", exact: true })
  await expect(zero).toContainText("0 published tool names")
  await expect(
    zero.getByRole("button", { name: "Test and discover zero", exact: true }),
  ).toHaveText("Test & discover")
  await expect(
    zero.getByRole("button", { name: "Edit fields for zero", exact: true }),
  ).toContainText("Edit")
  await zero.locator("summary", { hasText: "Connection and permission details" }).click()
  await expect(zero).toContainText("Configuration revision 1")
  await expect(zero.getByText("Server not allowed", { exact: true })).toBeVisible()
  await expect(zero).toContainText("Approved published tools: 0")
  await expect(zero).toContainText("allow both the server and the tool")
  await expect(zero).not.toContainText("Shared default")
  await expect(zero.getByRole("checkbox")).toHaveCount(0)
  await expect(zero.locator("time")).toHaveAttribute("datetime", "1970-01-01T00:00:02.000Z")
  await zero.locator("summary", { hasText: "Published tool names" }).click()
  await expect(zero.getByText("No published tool names.", { exact: true })).toBeVisible()
  await expect(
    page.getByRole("region", { name: "published connection", exact: true }),
  ).toContainText("1 published tool name")
  await page.getByRole("button", { name: "Manage tool and MCP server permissions" }).click()
  await page.getByRole("button", { name: "Expand all", exact: true }).click()
  for (const name of ["zero", "legacy-empty"])
    await page.getByRole("checkbox", { name: `Allow server ${name}`, exact: true }).check()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  const impact = page.getByRole("region", { name: "MCP permission impact" })
  await expect(impact.getByRole("group", { name: "zero" })).toContainText(
    "No change to permissions for known tools.",
  )
  await expect(impact.getByRole("group", { name: "legacy-empty" })).toContainText(
    "Tool inventory unavailable.",
  )
  expect(state.writes).toEqual([])
})

for (const outcome of ["success", "failure", "lost"] as const) {
  test(`explicit MCP test shows checking then ${outcome} without granting permission`, async ({
    page,
  }) => {
    const state = await setup(
      page,
      [connection("fixture", { state: "succeeded", revision: 1, completedAt: 1000 }, ["old-name"])],
      outcome,
    )
    const row = page.getByRole("region", { name: "fixture connection", exact: true })
    const before = structuredClone(state.saved)
    await row.getByRole("button", { name: "Test and discover fixture", exact: true }).click()
    await expect(testStatus(row)).toHaveText("Checking")
    await expect(row).toContainText("Published tool names: Unknown")
    await expect(row.getByText("Server not allowed", { exact: true })).toBeVisible()
    await state.release()
    await expect(testStatus(row)).toHaveText(
      outcome === "success" ? "Succeeded" : outcome === "failure" ? "Failed" : "Unknown",
    )
    await expect(row.getByText("Server not allowed", { exact: true })).toBeVisible()
    await row.locator("summary", { hasText: "Connection and permission details" }).click()
    await expect(row.getByText("Server not allowed", { exact: true })).toBeVisible()
    if (outcome !== "success") {
      await expect(row).toContainText("Published tool names: Unknown")
      await expect(row).toContainText("Approved published tools: Unknown")
    } else {
      await expect(row).toContainText("1 published tool name")
      await expect(row).toContainText("Approved published tools: 0")
      await row.locator("summary", { hasText: "Published tool names" }).click()
      await expect(row.getByText("mcp__fixture__new", { exact: true })).toBeVisible()
    }
    await page.getByRole("button", { name: "Manage tool and MCP server permissions" }).click()
    await page.getByRole("button", { name: "Expand all", exact: true }).click()
    await page.getByRole("checkbox", { name: "Allow server fixture", exact: true }).check()
    await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
    await expect(page.getByRole("region", { name: "MCP permission impact" })).toContainText(
      outcome === "success"
        ? "No change to permissions for known tools."
        : "Tool inventory unavailable.",
    )
    expect(state.writes.map(({ path }) => path)).toEqual(["/api/mcp/fixture/discover"])
    expect(state.saved).toEqual(before)
    expect(state.saved.servers).toEqual([])
    expect(state.saved.tools).not.toContain("old-name")
    expect(state.saved.tools).not.toContain("mcp__fixture__new")
  })
}

test("lost discovery cannot move unapproved names into an unrelated group grant", async ({
  page,
}) => {
  const success = { state: "succeeded", revision: 1, completedAt: 1000 } as const
  const state = await setup(
    page,
    [
      connection("fixture", success, ["old-name", "approved", "bash", "shared"]),
      connection("other", success, ["shared"]),
    ],
    "lost",
  )
  state.saved.servers = ["fixture"]
  state.saved.tools.push("approved")
  await page.reload()
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const tool = (name: string) =>
    page.getByRole("checkbox", { name: `Allow tool ${name}`, exact: true })
  await button("Test and discover fixture").click()
  await state.release()
  const fixture = page.getByRole("region", { name: "fixture connection" })
  await expect(testStatus(fixture)).toHaveText("Unknown")
  await expect(fixture.getByText("Server allowed", { exact: true })).toBeVisible()
  await button("Manage tool and MCP server permissions").click()
  await button("Expand all").click()
  await expect(tool("bash")).toHaveCount(1)
  await expect(tool("shared")).toHaveCount(1)
  const unknown = page.getByRole("region", { name: "Unknown source", exact: true })
  await expect(tool("approved")).toBeChecked()
  await unknown.getByRole("button", { name: "Clear group", exact: true }).click()
  await expect(tool("approved")).not.toBeChecked()
  await unknown.getByRole("button", { name: "Allow group", exact: true }).click()
  const preview = unknown.getByRole("group", { name: "New permissions: 1", exact: true })
  await expect(preview.locator("code")).toHaveText(["approved"])
  await expect(tool("approved")).not.toBeChecked()
  await preview.getByRole("button", { name: "Add to draft", exact: true }).click()
  await expect(tool("approved")).toBeChecked()
  await expect(tool("old-name")).toHaveCount(0)
  await expect(page.locator(".changes-bar")).toBeHidden()
  expect(state.writes.map(({ path }) => path)).toEqual(["/api/mcp/fixture/discover"])
})

test("MCP existing edit sends only a masked patch and no permission write", async ({ page }) => {
  const state = await setup(page, [connection("fixture", { state: "untested" })])
  await page.getByRole("button", { name: "Edit fields for fixture", exact: true }).click()
  await page
    .locator("summary")
    .filter({ hasText: /^Advanced server configuration JSON$/ })
    .click()
  await expect(
    page.getByRole("textbox", { name: "Server configuration JSON", exact: true }),
  ).toHaveValue("{}")
  await page
    .getByRole("textbox", { name: "Server configuration JSON", exact: true })
    .fill('{"description":"updated"}')
  await page.getByRole("button", { name: "Save connection", exact: true }).click()
  await expect.poll(() => state.writes.length).toBe(1)
  expect(state.writes).toEqual([
    { path: "/api/mcp/fixture", data: { revision: 1, config: { description: "updated" } } },
  ])
  expect(state.saved.servers).toEqual([])
  expect(state.saved.tools).not.toContain("mcp__fixture__read")
})
