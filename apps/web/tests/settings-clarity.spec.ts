import { expect, test } from "@playwright/test"
import { navigate } from "./admin-fixture.js"
import { clarityFixture } from "./clarity-fixture.js"

test("baseline: existing source groups retain metadata independently of paused chats", async ({
  page,
}) => {
  const state = await clarityFixture(page)
  await navigate(page, "Tool permissions")
  await page.getByRole("button", { name: "Expand all", exact: true }).click()
  await expect(page.getByRole("region", { name: "MCP: example", exact: true })).toBeVisible()
  await expect(page.getByRole("region", { name: "MCP: second", exact: true })).toBeVisible()
  await expect(page.locator(".permission-row:visible")).toHaveCount(205)
  expect(state.policy().pausedChatIds).toEqual([44])
  expect(state.writes).toEqual([])
})

test("settings application and scoped model setup are separate", async ({ page }) => {
  const state = await clarityFixture(page)
  state.inventory.providers.forEach((provider) => {
    if (provider.id === "fixture") provider.configured = false
  })
  await page.reload()
  await expect(page.locator("#save-status")).toContainText("Settings saved and applied.")
  await navigate(page, "Model providers")
  const setup = page.getByRole("region", { name: "Bot model setup", exact: true })
  await expect(setup).toContainText("Authentication required")
  await setup.getByRole("button", { name: "Configure provider", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Providers & models", exact: true })).toBeVisible()
  await expect(page.locator("#provider-auth-action")).toBeVisible()
  expect(state.writes).toEqual([])
})

test("status filters retain hidden tool edits", async ({ page }) => {
  const state = await clarityFixture(page)
  await navigate(page, "Tool permissions")
  await page.getByRole("checkbox", { name: "Allow tool builtin_1", exact: true }).uncheck()
  const filter = page.getByRole("combobox", { name: "Tool status", exact: true })
  await filter.click()
  await page.getByRole("option", { name: "Not in inventory", exact: true }).click()
  await expect(page.locator(".permission-row:visible")).toHaveCount(1)
  await expect(page.locator(".permission-row:visible")).toContainText("stored_missing")
  await expect(
    page.getByRole("region", { name: "Permission editing scope", exact: true }),
  ).toContainText("1 pending policy change")
  await filter.click()
  await page.getByRole("option", { name: "All", exact: true }).click()
  await expect(
    page.getByRole("checkbox", { name: "Allow tool builtin_1", exact: true }),
  ).not.toBeChecked()
  expect(state.writes).toEqual([])
})

test("bot model selection changes only the model without modifying its allowlist", async ({
  page,
}) => {
  const state = await clarityFixture(page)
  const before = structuredClone(state.policy())
  await navigate(page, "Model providers")
  await page.getByRole("combobox", { name: "Bot model", exact: true }).click()
  await page.getByRole("option", { name: "Other", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Providers & models", exact: true })).toBeVisible()
  expect(state.writes).toEqual([])
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  await expect(page.getByRole("alertdialog")).toContainText("fixture/other")
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Save changes", exact: true })
    .click()
  await expect.poll(() => state.policy().model).toBe("fixture/other")
  expect(state.policy().models).toEqual(["fixture/test", "fixture/other", "second/model"])
  expect(state.policy().pausedChatIds).toEqual([44])
  expect(state.writes).toEqual([
    {
      path: "/api/settings",
      body: {
        revision: 1,
        policy: {
          ...before,
          model: "fixture/other",
        },
      },
    },
  ])
})

test("bot authentication is managed once, not repeated across access rows", async ({ page }) => {
  const state = await clarityFixture(page)
  state.inventory.providers.forEach((provider) => {
    if (provider.id === "fixture") provider.configured = false
  })
  await page.reload()
  const table = page.getByRole("table")
  await expect(table.locator("tbody tr")).toHaveCount(20)
  await expect(table).not.toContainText("Authentication required")
  await expect(table.getByRole("button", { name: "Configure provider" })).toHaveCount(0)
  await navigate(page, "Model providers")
  const setup = page.getByRole("region", { name: "Bot model setup" })
  await expect(setup).toContainText("Authentication required")
  await expect(setup.getByRole("button", { name: "Configure provider" })).toHaveCount(1)
  expect(state.writes).toEqual([])
})
