import { expect, test } from "@playwright/test"
import { navigate } from "./admin-fixture.js"
import { clarityFixture } from "./clarity-fixture.js"

for (const scenario of [
  "pending",
  "failed",
  "unknown inventory",
  "local only",
  "no model",
] as const) {
  test(`saved model setup remains scoped with ${scenario}`, async ({ page }) => {
    const state = await clarityFixture(page)
    if (scenario === "pending") state.application.lag = 1
    if (scenario === "failed") state.application.status = "failed"
    if (scenario === "unknown inventory") state.inventory.providers = []
    if (scenario === "no model") state.policy().model = null
    await page.reload()
    const bar = page.locator("#save-status")
    if (scenario === "pending") await expect(bar).toContainText("waiting to apply")
    else if (scenario === "failed") await expect(bar).toContainText("application failed")
    else await expect(bar).toContainText("Settings saved and applied.")
    await navigate(page, "Model providers")
    const setup = page.getByRole("region", { name: "Bot model setup", exact: true })
    await expect(setup).toContainText(
      scenario === "unknown inventory"
        ? "Model unavailable"
        : scenario === "no model"
          ? "Choose an allowed model"
          : "Model response not checked.",
    )
    await expect(setup).not.toContainText("Ready")
    if (scenario === "no model") {
      await expect(
        page.getByRole("combobox", { name: "Thinking level", exact: true }),
      ).toBeDisabled()
      await navigate(page, "Chats")
      await expect(page.getByRole("table")).not.toContainText("Configure provider")
      expect(state.policy().model).toBeNull()
    }
    expect(state.writes).toEqual([])
  })
}

test("an unsaved model cannot repair saved setup and missing references stay visible", async ({
  page,
}) => {
  const state = await clarityFixture(page)
  state.policy().model = "missing/model"
  await page.reload()
  await navigate(page, "Model providers")
  const setup = page.getByRole("region", { name: "Bot model setup", exact: true })
  const model = page.getByRole("combobox", { name: "Bot model", exact: true })
  await expect(model).toContainText("missing/model")
  await expect(setup).toContainText("is not in Allowed models")
  await model.click()
  await expect(
    page.getByRole("option", { name: "missing/model (unavailable)", exact: true }),
  ).toBeDisabled()
  await page.getByRole("option", { name: "Other", exact: true }).click()
  await expect(setup).toContainText("This model selection is not saved yet.")
  await expect(model).toHaveAttribute("title", "fixture/other")
  expect(state.policy().model).toBe("missing/model")
  await navigate(page, "Model Providers")
  await expect(
    page.getByRole("button", { name: "Manage provider missing", exact: true }),
  ).toBeVisible()
  await page.getByRole("button", { name: "Manage provider missing", exact: true }).click()
  await expect(page.getByText(/^Bot model: .*Allowed models from this provider:/)).toContainText(
    "missing/model",
  )
  await expect(
    page.getByText(/^Bot model: .*Allowed models from this provider:/),
  ).not.toContainText("fixture/other")
  expect(state.writes).toEqual([])
})

test("authentication repair targets the bot model and pending provider replacement is explicit", async ({
  page,
}) => {
  const state = await clarityFixture(page)
  state.policy().model = "second/model"
  state.policy().models = state.policy().models.filter((ref) => ref !== "fixture/other")
  await page.reload()
  await navigate(page, "Model Providers")
  await page.getByRole("button", { name: "Manage provider fixture", exact: true }).click()
  await page.getByRole("button", { name: /^Model: / }).click()
  await page.getByRole("option", { name: /Other/ }).click()
  await page.getByRole("button", { name: "Edit bot model", exact: true }).click()
  const repair = page
    .getByRole("region", { name: "Bot model setup" })
    .getByRole("button", { name: "Configure provider", exact: true })
  page.once("dialog", (dialog) => dialog.dismiss())
  await repair.click()
  await expect(repair).toBeVisible()
  await expect(page.locator("#save-status")).toContainText("Provider: Unsaved selection")
  await page.getByRole("button", { name: "Manage provider fixture", exact: true }).click()
  await expect(page.getByRole("button", { name: /^Model: / })).toContainText("Other")
  await page.getByRole("button", { name: "Edit bot model", exact: true }).click()
  page.once("dialog", (dialog) => dialog.accept())
  await repair.click()
  await expect(page.getByRole("heading", { name: "Second", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Model: / })).not.toContainText("Other")
  await expect(page.locator("#provider-authentication")).toBeFocused()
  expect(state.writes).toEqual([])
})

test("clear-model confirmation stages only its fields and closes on history navigation", async ({
  page,
}) => {
  const state = await clarityFixture(page)
  const before = structuredClone(state.policy())
  await navigate(page, "Model providers")
  const clear = page.getByRole("button", { name: "Clear bot model", exact: true })
  await clear.click()
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  expect(state.policy()).toEqual(before)
  await clear.click()
  await page.goBack()
  await expect(page.getByRole("alertdialog")).toHaveCount(0)
  await navigate(page, "Model providers")
  await clear.click()
  await page.getByRole("button", { name: "Clear model in draft", exact: true }).click()
  expect(state.writes).toEqual([])
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  await page.getByRole("button", { name: "Save changes", exact: true }).click()
  await expect.poll(() => state.policy().model).toBeNull()
  expect(state.policy()).toEqual({
    ...before,
    model: null,
    thinking: "off",
  })
})

test("filters compose with search and do not overwrite expansion, capabilities, or duplicate-name permissions", async ({
  page,
}) => {
  const state = await clarityFixture(page)
  await navigate(page, "Tool permissions")
  await page.getByRole("button", { name: "Collapse all", exact: true }).click()
  const filter = page.getByRole("combobox", { name: "Tool status", exact: true })
  await filter.click()
  await page.getByRole("option", { name: "Capability unavailable", exact: true }).click()
  await expect(page.locator(".permission-row:visible")).toHaveCount(1)
  await expect(page.locator(".permission-row:visible")).toContainText("Requires local credentials")
  await page.getByRole("checkbox", { name: "Allow tool builtin_0", exact: true }).uncheck()
  const search = page.getByRole("textbox", { name: "Search tools and servers", exact: true })
  await search.fill("unknown")
  await expect(page.getByText("No matching tools or servers.", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Clear tool filters", exact: true }).click()
  await expect(
    page
      .getByRole("region", { name: "Individual tool permissions", exact: true })
      .getByRole("listitem"),
  ).toHaveCount(0)
  await expect(
    page.getByRole("region", { name: "MCP server permissions", exact: true }).getByRole("listitem"),
  ).toHaveCount(0)
  await page.getByRole("button", { name: "Expand all", exact: true }).click()
  await expect(
    page.getByRole("checkbox", { name: "Allow tool builtin_0", exact: true }),
  ).not.toBeChecked()
  const duplicate = page.getByRole("checkbox", {
    name: "Allow tool mcp__example__tool_0",
    exact: true,
  })
  await expect(duplicate).toHaveCount(2)
  await duplicate.first().uncheck()
  await expect(duplicate.last()).not.toBeChecked()
  await expect(
    page.getByRole("region", { name: "Permission editing scope", exact: true }),
  ).toContainText("2 pending policy changes")
  expect(state.writes).toEqual([])
})

test("model review renders catalog text without interpreting markup", async ({ page }) => {
  const state = await clarityFixture(page)
  const provider = state.inventory.providers[0]
  if (!provider) throw new Error("Missing provider fixture")
  const id = "<script>globalThis.fixtureExecuted=true</script>"
  const ref = `fixture/${id}`
  provider.models.push({
    id,
    name: "Markup fixture",
    thinking: ["off"],
    reasoning: false,
    image: false,
  })
  state.policy().models.push(ref)
  await page.reload()
  await navigate(page, "Model providers")
  await page.getByRole("combobox", { name: "Bot model", exact: true }).click()
  await page.getByRole("option", { name: "Markup fixture", exact: true }).click()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  const review = page.getByRole("alertdialog")
  await expect(review).toContainText(ref)
  await expect(review.locator("script")).toHaveCount(0)
  expect(await page.evaluate(() => Object.hasOwn(globalThis, "fixtureExecuted"))).toBe(false)
  expect(state.writes).toEqual([])
})

test("a filtered permission change preserves stored references outside the inventory", async ({
  page,
}) => {
  const state = await clarityFixture(page)
  await navigate(page, "Tool permissions")
  const before = structuredClone(state.policy())
  await page.getByRole("checkbox", { name: "Allow tool builtin_99", exact: true }).uncheck()
  await page.getByRole("combobox", { name: "Tool status", exact: true }).click()
  await page.getByRole("option", { name: "Not in inventory", exact: true }).click()
  await expect(
    page.getByRole("region", { name: "Permission editing scope", exact: true }),
  ).toContainText("1 pending policy change")
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  await expect(page.getByRole("alertdialog")).toContainText(
    "applies to all active chats; does not grant chat access",
  )
  await page.getByRole("button", { name: "Save changes", exact: true }).click()
  await expect
    .poll(() => state.policy())
    .toEqual({ ...before, tools: before.tools.filter((name) => name !== "builtin_99") })
  expect(state.policy().tools).toContain("stored_missing")
  await page.getByRole("button", { name: "Clear tool filters", exact: true }).click()
  const row = page.locator(".permission-row").filter({
    has: page.getByRole("checkbox", { name: "Allow tool builtin_99", exact: true }),
  })
  await expect(row).toContainText("Not selected")
  await expect(
    row.getByRole("checkbox", { name: "Allow tool builtin_99", exact: true }),
  ).not.toBeChecked()
  expect(state.writes).toHaveLength(1)
})
