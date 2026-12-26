import { commandIds } from "@narumitw/sumire-policy"
import { expect, type Page, test } from "@playwright/test"
import { adminFixture, inventory, navigate } from "./admin-fixture.js"
import { policyRecoveryFixture } from "./policy-recovery-fixture.js"

const toggle = (page: Page, name: string) => page.getByRole("switch", { name, exact: true })
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const breakdown = (page: Page) =>
  page.locator(".slash-commands").getByRole("status").locator(".status-label")

async function saveReviewed(page: Page) {
  await button(page, "Save changes").click()
  await expect(page.locator('#save-status[data-compact="true"]')).toBeVisible()
}

for (const width of [1440, 390]) {
  test(`pause and resume the original selections at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    const fixture = await policyRecoveryFixture(page)
    const before = fixture.snapshot().policy
    const enabled = commandIds.filter((id) => id !== "bash" && id !== "reset")
    const pause = toggle(page, "Pause all commands")
    const bash = toggle(page, "/bash")
    const reset = toggle(page, "/reset")
    const capture = async (state: string, count: number) => {
      await expect(page.getByRole("heading", { name: "Slash commands", exact: true })).toBeVisible()
      await expect(page.getByText(`${count} of 10 selected`)).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await page.screenshot({
        path: testInfo.outputPath(`commands-${width}-${state}.png`),
        fullPage: true,
        animations: "disabled",
      })
    }

    await navigate(page, "Slash commands")
    await expect(page).toHaveURL(/section=Slash\+commands/)
    await capture("initial", 10)
    await expect(breakdown(page)).toHaveText([
      "Available: 8",
      "Needs native backend: 1",
      "Admin only: 1",
    ])
    await expect(bash).toBeChecked()
    await expect(bash).toHaveAccessibleDescription(/Needs native backend/)
    await expect(toggle(page, "/admin")).toHaveAccessibleDescription(/Admin only/)
    await bash.focus()
    await page.keyboard.press("Space")
    await expect(bash).toBeFocused()
    await expect(bash).not.toBeChecked()
    await expect(bash).toHaveAccessibleDescription(/Disabled/)
    await reset.press("Space")
    await expect(page.getByRole("region", { name: "Common tasks" })).toContainText(
      "2 of 3 selected",
    )
    await expect(page.getByRole("region", { name: "Conversation management" })).toContainText(
      "1 of 2 selected",
    )
    await pause.press("Space")
    await expect(pause).toBeChecked()
    await expect(breakdown(page)).toHaveText(["Available: 0", "Paused: 10"])
    await expect(toggle(page, "/help")).toBeChecked()
    await expect(page.getByRole("switch", { disabled: true })).toHaveCount(10)
    await expect(
      page
        .getByRole("region", { name: "Slash commands", exact: true })
        .getByText("Paused", { exact: true }),
    ).toHaveCount(10)
    await navigate(page, "Skills")
    await button(page, "Review and save changes").click()
    const review = page.getByRole("alertdialog")
    await expect(review.getByRole("listitem")).toHaveCount(3)
    for (const text of [
      "Pause all commands",
      "Disable /bash",
      "Disable /reset",
      "Active work will be cancelled",
      "Abort streaming",
      "/allow",
      "/admin",
    ]) {
      await expect(review).toContainText(text)
    }
    await review
      .getByRole("listitem")
      .filter({ hasText: "Disable /reset" })
      .getByRole("button")
      .click()
    await expect(page.getByRole("listitem").filter({ has: reset })).toBeFocused()
    expect(fixture.writes).toEqual([])
    await button(page, "Review and save changes").click()
    await saveReviewed(page)
    expect(fixture.snapshot().policy).toEqual({
      ...before,
      slashCommands: { paused: true, enabled },
    })
    await page.reload()
    await expect(pause).toBeChecked()
    await expect(bash).toBeDisabled()
    await expect(bash).not.toBeChecked()
    await expect(reset).not.toBeChecked()
    await capture("paused", 8)

    await pause.click()
    await expect(bash).toBeEnabled()
    await expect(reset).toHaveAccessibleDescription(/Disabled/)
    await expect(toggle(page, "/help")).toHaveAccessibleDescription(/Available/)
    await expect(breakdown(page)).toHaveText(["Available: 7", "Disabled: 2", "Admin only: 1"])
    await button(page, "Review and save changes").click()
    await expect(review.getByRole("listitem")).toHaveCount(1)
    await expect(review).toContainText("Resume selected commands")
    await saveReviewed(page)
    await page.reload()
    await expect(pause).not.toBeChecked()
    await expect(bash).not.toBeChecked()
    await expect(reset).not.toBeChecked()
    await capture("resumed", 8)
    expect(fixture.snapshot().policy).toEqual({
      ...before,
      slashCommands: { paused: false, enabled },
    })
  })
}

test("previews the tool draft without granting or revoking bash", async ({ page }) => {
  const requests = await adminFixture(page)
  const tools = ["bash", "just_bash"]
  await page.route("**/api/inventory", (route) =>
    route.fulfill({ json: { ...inventory, vmBackend: "native", tools, builtInTools: tools } }),
  )
  await page.goto("/?section=Slash+commands")
  const bash = toggle(page, "/bash")
  await expect(bash).toHaveAccessibleDescription(/Needs bash permission/)
  await expect(breakdown(page)).toHaveText([
    "Available: 8",
    "Needs bash permission: 1",
    "Admin only: 1",
  ])
  await bash.click()
  await navigate(page, "Tool permissions")
  const grant = page.getByRole("checkbox", { name: "Allow tool bash", exact: true })
  await expect(grant).not.toBeChecked()
  await grant.check()
  await navigate(page, "Slash commands")
  await expect(bash).not.toBeChecked()
  await bash.click()
  await expect(bash).toHaveAccessibleDescription(/Available/)
  await expect(breakdown(page)).toHaveText(["Available: 9", "Admin only: 1"])
  await bash.click()
  await navigate(page, "Tool permissions")
  await expect(grant).toBeChecked()
  page.once("dialog", (dialog) => dialog.accept())
  await button(page, "Discard settings changes").click()
  await navigate(page, "Slash commands")
  await expect(bash).toBeChecked()
  await expect(bash).toHaveAccessibleDescription(/Needs bash permission/)
  expect(requests.every((request) => request.startsWith("GET "))).toBe(true)
})

test("recovers an empty selection after a failed save only by explicit choice", async ({
  page,
}) => {
  const fixture = await policyRecoveryFixture(page)
  fixture.advance((policy) => {
    policy.slashCommands.enabled = ["admin", "allow", "cancel"]
  })
  await page.goto("/?section=Slash+commands")
  for (const name of ["/admin", "/allow", "/cancel"]) await toggle(page, name).press("Space")
  await expect(page.getByText("0 of 10 selected")).toBeVisible()
  await expect(breakdown(page)).toHaveText(["Available: 0", "Disabled: 10"])
  fixture.advance((policy) => {
    policy.slashCommands.enabled = ["help"]
    policy.thinking = "low"
  })
  await button(page, "Review and save changes").click()
  const review = page.getByRole("alertdialog")
  await expect(review).toContainText("Browser sign-in")
  await expect(review).toContainText("cannot request access")
  await expect(review).toContainText("Abort streaming")
  await button(page, "Save changes").click()
  await expect(page.getByRole("alert")).toContainText("Fixture revision advanced")
  await expect(page.getByText("0 of 10 selected")).toBeVisible()
  await button(page, "Load latest and review draft").click()
  const recover = button(page, "Use recovered draft")
  await expect(recover).toBeDisabled()
  await page
    .getByRole("radiogroup", { name: "Slash commands" })
    .getByRole("radio", { name: "Use draft value" })
    .click()
  await recover.click()
  await expect(review.getByRole("listitem")).toHaveCount(1)
  await expect(review).toContainText("Disable /help")
  await saveReviewed(page)
  await page.reload()
  await expect(page.getByText("0 of 10 selected")).toBeVisible()
  const pause = toggle(page, "Pause all commands")
  await pause.click()
  await expect(page.getByRole("switch", { checked: true })).toHaveCount(1)
  await pause.click()
  await expect(page.getByRole("switch", { checked: true })).toHaveCount(0)
  expect(fixture.snapshot().policy.slashCommands.enabled).toEqual([])
  expect(fixture.snapshot().policy.thinking).toBe("low")
})
