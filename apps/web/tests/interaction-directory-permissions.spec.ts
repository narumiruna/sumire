import { expect, type Page, test } from "@playwright/test"
import { navigate } from "./admin-fixture.js"
import { remediationFixture } from "./remediation-fixture.js"

async function fixture(page: Page) {
  const state = await remediationFixture(page)
  state.policy().pausedChatIds = [42]
  const chats = [
    { id: 42, name: "Approved but paused 👩‍💻 日本語 ".repeat(6), type: "private" },
    { id: 43, name: "Unapproved chat", type: "private" },
  ]
  const reads: URLSearchParams[] = []
  await page.route("**/api/chats?*", async (route) => {
    reads.push(new URL(route.request().url()).searchParams)
    return route.fulfill({ json: chats })
  })
  await page.reload()
  await expect(row(page, 42)).toContainText("Approved but paused")
  return { ...state, reads }
}

function row(page: Page, id: number) {
  return page
    .getByRole("table", { name: "Chat access", exact: true })
    .locator(`tr[data-chat-id="${id}"]`)
}

for (const width of [1440, 390, 320]) {
  test(`chat access separates saved and draft decisions from shared settings at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const state = await fixture(page)
    const before = structuredClone(state.policy())
    const table = page.getByRole("table", { name: "Chat access", exact: true })
    await expect(table.getByRole("columnheader")).toHaveText([
      "Name and ID",
      "Type",
      "Access status",
      "Actions",
    ])
    await expect(table.locator('th[scope="col"]')).toHaveCount(4)
    const approved = row(page, 42)
    await expect(approved.getByRole("rowheader")).toContainText("日本語")
    await expect(approved.getByText("42", { exact: true })).toBeVisible()
    await expect(approved).toContainText("Saved: Paused")
    await expect(approved.getByRole("button", { name: "Resume ID 42" })).toBeVisible()
    await expect(approved.getByRole("button", { name: "Configure" })).toHaveCount(0)
    await expect(approved.locator("a button, button button")).toHaveCount(0)
    await expect(row(page, 43)).toHaveCount(0)
    await page.getByRole("textbox", { name: "Telegram ID to approve" }).fill("43")
    await page.getByRole("button", { name: "Review approval", exact: true }).click()
    const review = page.getByRole("alertdialog")
    await expect(review).toContainText("approve 43")
    await review.getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(row(page, 43)).toContainText("Saved: Not approved")
    await expect(row(page, 43)).toContainText("Draft: Enabled")
    await approved.getByRole("button", { name: "Revoke access for ID 42" }).click()
    await expect(approved).toContainText("Saved: Paused")
    await expect(approved).toContainText("Draft: Revoked")
    const undo = approved.getByRole("button", { name: "Undo changes for ID 42" })
    await expect(undo).toBeFocused()
    await undo.press("Enter")
    await expect(approved).not.toContainText("Draft:")
    await expect(approved.getByRole("button", { name: "Resume ID 42" })).toBeFocused()
    expect(state.writes).toEqual([])
    expect(state.policy()).toEqual(before)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

test("chat access search uses local names and complete IDs, without individual chat lookups", async ({
  page,
}) => {
  const state = await fixture(page)
  const search = page.getByRole("searchbox", { name: "Search chats", exact: true })
  await search.fill("4")
  await expect(row(page, 42)).toHaveCount(0)
  await search.fill("日本語")
  await expect(row(page, 42)).toBeVisible()
  await search.fill("42")
  await expect(row(page, 42)).toBeVisible()
  await expect(row(page, -100)).toHaveCount(0)
  await row(page, 42).getByRole("button", { name: "Resume ID 42" }).press("Space")
  await expect(row(page, 42)).toContainText("Draft: Enabled")
  expect(state.reads.map((params) => params.toString())).toEqual(["offset=0"])
  await navigate(page, "Tool permissions")
  await navigate(page, "Chats")
  await expect(search).toHaveValue("42")
  await expect(row(page, 42)).toContainText("Draft: Enabled")
  expect(state.reads.every((params) => !params.has("id") && !params.has("q"))).toBe(true)
  expect(state.writes).toEqual([])
})

test("provider diagnostics stay outside chat access even with an unknown inventory", async ({
  page,
}) => {
  const state = await fixture(page)
  state.inventory.providers = []
  await page.reload()
  const approved = row(page, 42)
  await expect(approved).toContainText("Saved: Paused")
  await expect(approved).not.toContainText(/Ready|Needs attention|fixture\/test/)
  await expect(approved.getByRole("link")).toHaveCount(0)
  await navigate(page, "Model providers")
  await expect(page.getByRole("heading", { name: "Providers & models", exact: true })).toBeVisible()
  expect(state.writes).toEqual([])
})

test("legacy chat links cannot open a permission override or change the bot policy", async ({
  page,
}) => {
  const state = await fixture(page)
  const before = structuredClone(state.policy())
  await page.goto("/?section=Chats&chat=42")
  await expect(row(page, 42)).toBeVisible()
  await expect(page.getByRole("group", { name: "Authorized tools", exact: true })).toHaveCount(0)
  await navigate(page, "Tool permissions")
  const scope = page.getByRole("region", { name: "Permission editing scope", exact: true })
  await expect(scope).toContainText("all active chats")
  await expect(scope.getByRole("button")).toHaveCount(0)
  await expect(
    page.getByRole("checkbox", { name: "Allow tool read_url_content", exact: true }),
  ).toBeChecked()
  await expect(page.getByRole("checkbox", { name: /Inherit|Default chat/ })).toHaveCount(0)
  expect(state.policy()).toEqual(before)
  expect(state.writes).toEqual([])
})

test("a filtered permission removal stays in review and saves without affecting paused chats", async ({
  page,
}) => {
  const state = await fixture(page)
  const before = structuredClone(state.policy())
  await navigate(page, "Tool permissions")
  const permission = page.getByRole("checkbox", {
    name: "Allow tool read_url_content",
    exact: true,
  })
  await permission.uncheck()
  await page
    .getByRole("textbox", { name: "Search tools and servers", exact: true })
    .fill("no-matching-tool")
  await expect(page.getByText("No matching tools or servers.", { exact: true })).toBeVisible()
  await expect(
    page.getByRole("region", { name: "Permission editing scope" }).getByRole("status"),
  ).toContainText("1 pending policy change")
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  const review = page.getByRole("alertdialog")
  await expect(review).toContainText("Authorized tools: 0 added, 1 removed")
  await expect(review).toContainText("applies to all active chats")
  await review.getByRole("button", { name: "Cancel", exact: true }).click()
  await page.getByRole("button", { name: "Clear tool filters", exact: true }).click()
  await expect(permission).not.toBeChecked()
  expect(state.policy()).toEqual(before)
  expect(state.writes).toEqual([])
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  await review.getByRole("button", { name: "Save changes", exact: true }).click()
  await expect.poll(state.policy).toEqual({ ...before, tools: [] })
  expect(state.writes.map((write) => write.path)).toEqual(["/api/settings"])
})

test("a blocked MCP tool names the server rule and its repair focuses the matching gate", async ({
  page,
}) => {
  const state = await fixture(page)
  state.policy().tools.push("mcp_fixture_read")
  const server = state.inventory.mcp[0]
  if (!server) throw new Error("Missing fixture MCP server")
  server.tools = ["mcp_fixture_read"]
  await page.reload()
  await navigate(page, "Tool permissions")
  await page.getByRole("button", { name: "Collapse all", exact: true }).click()
  const search = page.getByRole("textbox", { name: "Search tools and servers", exact: true })
  await search.fill("mcp_fixture_read")
  const tool = page.locator('.permission-row[data-permission-name="mcp_fixture_read"]')
  await expect(tool.getByRole("checkbox")).toBeChecked()
  await expect(tool).toContainText("MCP server permission required: fixture")
  await expect(tool).toContainText("Server gate blocked")
  await tool.getByRole("button", { name: "Review server gate fixture", exact: true }).click()
  const gate = page.getByRole("checkbox", { name: "Allow server fixture", exact: true })
  await expect(gate).toBeFocused()
  await expect(gate).not.toBeChecked()
  await expect(search).toHaveValue("")
  await expect(page.getByRole("button", { name: /Built-in tools ·/ })).toHaveAttribute(
    "aria-expanded",
    "false",
  )
  await gate.press("Space")
  await expect(tool.getByRole("checkbox")).toHaveAccessibleDescription("Allowed")
  expect(state.policy().servers).toEqual([])
  expect(state.writes).toEqual([])
})
