import { expect, test } from "@playwright/test"
import { inventory } from "./admin-fixture.js"
import { policyRecoveryFixture } from "./policy-recovery-fixture.js"

test("reviews the latest server changes without reusing names from a previous revision", async ({
  page,
}) => {
  const fixture = await policyRecoveryFixture(page)
  const tools = ["shared_search", "drive_list"]
  fixture.advance((policy) => {
    policy.tools = tools
  })
  const observation = {
    state: "succeeded",
    revision: fixture.snapshot().revision,
    completedAt: 1000,
  }
  const mcp = [
    { ...inventory.mcp[0], observation, name: "drive", tools },
    { ...inventory.mcp[0], observation, name: "docs", tools: ["shared_search"] },
  ]
  await page.route("**/api/inventory", (route) => route.fulfill({ json: { ...inventory, mcp } }))
  await page.goto("/?section=Tool+permissions")
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  await button("Expand all").click()
  await page.getByRole("checkbox", { name: "Allow server drive", exact: true }).check()
  await button("Review and save changes").click()
  const review = page.getByRole("alertdialog")
  const drive = review.getByRole("group", { name: "drive", exact: true })
  await expect(drive.locator("code")).toHaveText(tools)

  fixture.advance((policy) => {
    policy.servers = ["docs"]
    policy.tools = ["shared_search"]
  })
  const latest = fixture.snapshot()
  await button("Save changes").click()
  await button("Load latest and review draft").click()
  await page
    .getByRole("radiogroup", { name: "Authorized MCP servers", exact: true })
    .getByRole("radio", { name: "Use draft value", exact: true })
    .click()
  await button("Use recovered draft").click()

  const docs = review.getByRole("group", { name: "docs", exact: true })
  await expect(drive).toContainText("Allow server: drive")
  await expect(docs).toContainText("Revoke server permission: docs")
  for (const server of [drive, docs]) {
    await expect(server).toContainText("Tool inventory unavailable.")
    await expect(server.locator("code")).toHaveCount(0)
  }
  await expect(review.getByRole("listitem")).toHaveText([
    /Authorized MCP servers: 1 added, 1 removed/,
  ])
  expect(fixture.writes).toHaveLength(1)
  await button("Save changes").click()
  await expect(page.locator('#save-status[data-compact="true"]')).toBeVisible()
  expect(fixture.writes[1]).toEqual({
    revision: latest.revision,
    policy: { ...latest.policy, servers: ["drive"] },
  })
})
