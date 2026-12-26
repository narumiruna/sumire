import { initialPolicy, policySchema, validateReferences } from "@narumitw/sumire-policy"
import { expect, type Page, test } from "@playwright/test"
import type { Inventory, Policy } from "../src/api.js"
import { navigate } from "./admin-fixture.js"

async function setup(page: Page) {
  let saved = initialPolicy()
  saved.skills = ["load-public-url", "missing"]
  saved.privateUsers = [42, 43]
  saved.pausedChatIds = [43]
  const inventory: Inventory = {
    tools: [],
    providers: [],
    mcp: [],
    skills: [
      { name: "load-public-url", description: "Load a public page with URL tools." },
      { name: "expenses", description: "Manage expenses safely." },
      { name: "new-skill", description: "Not enabled yet." },
    ],
  }
  let revision = 1
  const writes: string[] = []
  await page.route("**/api/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() !== "GET") writes.push(url.pathname)
    if (url.pathname === "/api/session")
      return route.fulfill({ json: { actor: "42", csrf: "fixture" } })
    if (url.pathname === "/api/settings") {
      if (request.method() === "PUT") {
        const policy: Policy = policySchema.parse(request.postDataJSON().policy)
        try {
          validateReferences(policy)
        } catch (error) {
          return route.fulfill({ status: 400, json: { error: String(error) } })
        }
        saved = policy
        revision++
      }
      return route.fulfill({
        json: { policy: saved, revision, applied: revision, status: "applied" },
      })
    }
    if (url.pathname === "/api/inventory") return route.fulfill({ json: inventory })
    if (url.pathname === "/api/chats")
      return route.fulfill({
        json: [
          { id: 42, name: "Active chat", type: "private" },
          { id: 43, name: "Paused chat", type: "private" },
        ],
      })
    return route.fulfill({ json: [] })
  })
  await page.goto("/?section=Skills")
  await expect(page.getByRole("heading", { name: "Skills", exact: true })).toBeVisible()
  return { saved: () => saved, writes }
}

async function save(page: Page) {
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  await page.getByRole("button", { name: "Save changes", exact: true }).click()
}

for (const width of [1440, 390]) {
  test(`skills retain drafts and save independently of tools at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const state = await setup(page)
    const enable = page.getByRole("checkbox", { name: "Enable skill expenses", exact: true })
    const loaded = page.getByRole("region", { name: "Skill load-public-url", exact: true })
    await expect(
      loaded.getByText("Load a public page with URL tools.", { exact: true }),
    ).toBeVisible()
    await expect(loaded.getByText("Full description", { exact: true })).toHaveCount(0)
    await expect(loaded.getByText("Enabled", { exact: true })).toBeVisible()
    await expect(loaded.getByRole("checkbox")).toHaveCount(1)
    await expect(loaded.getByRole("checkbox")).toBeChecked()
    const expenses = page.getByRole("region", { name: "Skill expenses", exact: true })
    await expect(expenses.getByText("Disabled", { exact: true })).toBeVisible()
    await expect(
      page.getByRole("checkbox", { name: "Enable skill new-skill", exact: true }),
    ).not.toBeChecked()
    await expect(page.getByRole("checkbox", { name: /Default chat|Globally enable/ })).toHaveCount(
      0,
    )
    await enable.focus()
    await page.keyboard.press("Space")
    await expect(enable).toBeChecked()
    await expect(enable).toBeFocused()
    await expect(expenses.getByText("Enabled", { exact: true })).toBeVisible()
    await expect(expenses.getByText("Pending change", { exact: true })).toBeVisible()
    await page.getByRole("textbox", { name: "Search skills" }).fill("expenses")
    await expect(
      page.getByRole("region", { name: "Skill load-public-url", exact: true }),
    ).toHaveCount(0)
    await expect(page.getByText("1 of 4 skills", { exact: true })).toBeVisible()
    await navigate(page, "Tool permissions")
    await navigate(page, "Skills")
    await expect(page.getByRole("textbox", { name: "Search skills" })).toHaveValue("expenses")
    await expect(enable).toBeChecked()
    expect(state.writes).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await save(page)
    await expect(page.getByText("Settings saved and applied.", { exact: true })).toBeVisible()
    expect(state.saved().skills).toEqual(["load-public-url", "missing", "expenses"])
    expect(state.saved().tools).toEqual([])
    expect(state.saved().pausedChatIds).toEqual([43])
    expect(state.saved().privateUsers).toEqual([42, 43])
    expect(state.writes).toEqual(["/api/settings"])
  })
}

test("installation instructions explain host maintenance without changing policy or skill files", async ({
  page,
}) => {
  const state = await setup(page)
  const saved = structuredClone(state.saved())
  const instructions = page.getByRole("button", { name: "Installation instructions", exact: true })
  await instructions.click()
  const dialog = page.getByRole("dialog", { name: "Installation instructions", exact: true })
  await expect(dialog).toContainText("Skill files require trusted host maintenance")
  await expect(dialog).toContainText("This page manages policy selections only")
  await expect(dialog).toContainText(
    "Install, update, or remove skill files on the host, then restart the bot to refresh this inventory.",
  )
  await expect(dialog.getByRole("button")).toHaveCount(1)
  await dialog.getByRole("button", { name: "Close", exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(instructions).toBeFocused()
  expect(state.writes).toEqual([])
  expect(state.saved()).toEqual(saved)
})

test("an empty skills list stays empty after saving and reloading for all chats", async ({
  page,
}) => {
  const state = await setup(page)
  const before = structuredClone(state.saved())
  await page.getByRole("checkbox", { name: "Enable skill load-public-url" }).uncheck()
  await page.getByRole("checkbox", { name: "Enable skill missing" }).uncheck()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  const review = page.getByRole("alertdialog")
  await expect(review).toContainText("Enabled skills: 0 added, 2 removed")
  await expect(review).toContainText("applies to all active chats")
  await review.getByRole("button", { name: "Save changes", exact: true }).click()
  await expect.poll(state.saved).toEqual({ ...before, skills: [] })
  await page.reload()
  await expect(page.getByRole("checkbox", { name: /Enable skill/ })).toHaveCount(3)
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(0)
  await navigate(page, "Chats")
  await expect(page.getByRole("table", { name: "Chat access" })).toContainText("Saved: Paused")
  await expect(page.getByRole("group", { name: "Enabled skills", exact: true })).toHaveCount(0)
  expect(state.writes).toEqual(["/api/settings"])
})

for (const width of [1440, 390]) {
  test(`missing skill stays editable until removal is saved at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const state = await setup(page)
    const before = structuredClone(state.saved())
    const missing = page.getByRole("region", { name: "Skill missing", exact: true })
    await expect(missing.getByText("Not loaded", { exact: true })).toBeVisible()
    await expect(missing.getByText("Full description", { exact: true })).toHaveCount(0)
    const toggle = missing.getByRole("checkbox", { name: "Enable skill missing", exact: true })
    await expect(toggle).toBeChecked()
    await toggle.uncheck()
    await expect(missing.getByText("Pending change", { exact: true })).toBeVisible()
    await toggle.check()
    await expect(missing.getByText("Pending change", { exact: true })).toHaveCount(0)
    await toggle.uncheck()
    await expect(toggle).not.toBeChecked()
    expect(state.saved()).toEqual(before)
    expect(state.writes).toEqual([])
    await save(page)
    await expect(missing).toHaveCount(0)
    expect(state.saved()).toEqual({ ...before, skills: ["load-public-url"] })
    expect(state.writes).toEqual(["/api/settings"])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}
