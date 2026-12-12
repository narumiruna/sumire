import { expect, type Page, test } from "@playwright/test"
import { navigate } from "./admin-fixture.js"
import { chatAccessFixture } from "./chat-access-fixture.js"

const action = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const row = (page: Page, id: number) => page.locator(`tr[data-chat-id="${id}"]`)

for (const width of [1440, 390, 320]) {
  test(`keyboard access, draft state and undo for all chat types at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const { table, writes } = await chatAccessFixture(page)
    const navigation = page.getByRole("navigation", {
      name: "Administration sections",
      includeHidden: true,
    })
    await expect(
      navigation.getByRole("link", { name: "Chats", exact: true, includeHidden: true }),
    ).toHaveCount(1)
    await expect(
      navigation.getByRole("link", { name: "Chat access", exact: true, includeHidden: true }),
    ).toHaveCount(0)
    await expect(table.getByRole("columnheader")).toHaveText([
      "Name and ID",
      "Type",
      "Access status",
      "Actions",
    ])
    await expect(table.locator("code")).toHaveText(["-101", "-100", "42"])
    await expect(table.getByText("Unapproved user")).toHaveCount(0)
    await expect(table.getByRole("link")).toHaveCount(0)
    await expect(page.getByRole("tab")).toHaveCount(0)
    await expect(page.getByRole("searchbox", { name: "Search chats" })).not.toBeFocused()
    const initialUrl = page.url()
    const scroll = page.locator(".chat-access-scroll")
    await scroll.focus()
    await page.keyboard.press("Tab")
    await expect(action(page, "Resume ID -101")).toBeFocused()
    for (const id of [-101, -100, 42]) {
      const paused = id === -101
      const entry = row(page, id)
      const toggle = action(page, `${paused ? "Resume" : "Pause"} ID ${id}`)
      const undo = action(page, `Undo changes for ID ${id}`)
      const revoke = action(page, `Revoke access for ID ${id}`)
      const saved = paused ? "Saved: Paused" : "Saved: Enabled"
      await expect(entry).toContainText(saved)
      await expect(toggle).toBeFocused()
      await expect(toggle).toBeInViewport()
      expect(await toggle.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none")
      await page.keyboard.press("Enter")
      await expect(entry).toContainText(saved)
      await expect(entry).toContainText(paused ? "Draft: Enabled" : "Draft: Paused")
      await expect(undo).toBeFocused()
      await expect(page.locator("#save-status")).toContainText("1 unsaved change")
      await page.keyboard.press("Space")
      await expect(entry).not.toContainText("Draft:")
      await expect(toggle).toBeFocused()
      await page.keyboard.press("Tab")
      await expect(revoke).toBeFocused()
      await page.keyboard.press("Enter")
      await expect(entry).toContainText(saved)
      await expect(entry).toContainText("Draft: Revoked")
      await expect(undo).toBeFocused()
      await expect(revoke).toHaveCount(0)
      await page.keyboard.press("Enter")
      await expect(toggle).toBeFocused()
      await expect(entry).not.toContainText("Draft:")
      await expect(page.getByRole("region", { name: "Pending changes", exact: true })).toHaveCount(
        0,
      )
      await page.keyboard.press("Tab")
      await page.keyboard.press("Tab")
    }
    expect(page.url()).toBe(initialUrl)
    expect(writes).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

test("pause, resume, and revocation save once per review, removing revoked paused IDs", async ({
  page,
}) => {
  const state = await chatAccessFixture(page)
  const original = structuredClone(state.policy())
  await action(page, "Pause ID 42").click()
  await action(page, "Resume ID -101").click()
  await action(page, "Revoke access for ID -100").click()
  expect(state.writes).toEqual([])
  await action(page, "Review and save changes").click()
  const dialog = page.getByRole("alertdialog")
  await expect(dialog).toContainText("Private-message access: pause 42")
  await expect(dialog).toContainText("Group/channel access: resume -101")
  await expect(dialog).toContainText("Group/channel access: revoke -100")
  await dialog.getByRole("button", { name: "Save changes", exact: true }).click()
  const first = { ...original, groups: [-101], pausedChatIds: [42] }
  await expect(row(page, 42)).toContainText("Saved: Paused")
  await expect(row(page, -101)).toContainText("Saved: Enabled")
  await expect(row(page, -100)).toHaveCount(0)
  await expect(state.table).not.toContainText("Draft:")
  expect(state.policy()).toEqual(first)
  await action(page, "Revoke access for ID 42").click()
  await action(page, "Review and save changes").click()
  await expect(dialog).toContainText("Private-message access: revoke 42")
  await expect(dialog).not.toContainText("resume 42")
  await dialog.getByRole("button", { name: "Save changes", exact: true }).click()
  await expect(row(page, 42)).toHaveCount(0)
  const second = { ...first, privateUsers: [], pausedChatIds: [] }
  expect(state.writes).toEqual([
    { method: "PUT", path: "/api/settings", body: { revision: 1, policy: first } },
    { method: "PUT", path: "/api/settings", body: { revision: 2, policy: second } },
  ])
})

test("undo restores the saved pause after a resume and revocation without losing another draft", async ({
  page,
}) => {
  const state = await chatAccessFixture(page)
  await action(page, "Pause ID 42").click()
  await action(page, "Resume ID -101").click()
  await action(page, "Revoke access for ID -101").click()
  await action(page, "Undo changes for ID -101").click()
  await expect(action(page, "Resume ID -101")).toBeVisible()
  await expect(row(page, -101)).not.toContainText("Draft:")
  await expect(row(page, 42)).toContainText("Draft: Paused")
  await action(page, "Review and save changes").click()
  const dialog = page.getByRole("alertdialog")
  await expect(dialog).toContainText("Private-message access: pause 42")
  await expect(dialog).not.toContainText("Group/channel access")
  await dialog.getByRole("button", { name: "Review Chats", exact: true }).click()
  await expect(page.locator("#chat-access-management")).toBeFocused()
  expect(state.writes).toEqual([])
})

test("a new approval can be undone or saved paused without granting active access first", async ({
  page,
}) => {
  const state = await chatAccessFixture(page)
  const original = structuredClone(state.policy())
  const input = page.getByRole("textbox", { name: "Telegram ID to approve" })
  const dialog = page.getByRole("alertdialog")
  for (const id of [43, -9999]) {
    await input.fill(String(id))
    await input.press("Enter")
    await expect(dialog).toContainText(`approve ${id}`)
    await dialog.getByRole("button", { name: "Cancel" }).click()
    const entry = row(page, id)
    await expect(entry).toContainText("Saved: Not approved")
    await expect(entry).toContainText("Draft: Enabled")
    await expect(entry).toContainText(id > 0 ? "Unapproved user" : "Unnamed chat")
    await action(page, `Pause ID ${id}`).click()
    await expect(entry).toContainText("Draft: Paused")
    if (id > 0) {
      await action(page, `Undo changes for ID ${id}`).click()
      await expect(input).toBeFocused()
      await expect(entry).toHaveCount(0)
      await expect(page.getByRole("region", { name: "Pending changes", exact: true })).toHaveCount(
        0,
      )
    }
  }
  expect(state.writes).toEqual([])
  await action(page, "Review and save changes").click()
  await expect(dialog).toContainText("Group/channel access: approve and pause -9999")
  await dialog.getByRole("button", { name: "Save changes", exact: true }).click()
  await expect(row(page, -9999)).toContainText("Saved: Paused")
  expect(state.policy()).toEqual({
    ...original,
    groups: [-100, -101, -9999],
    pausedChatIds: [-101, -9999],
  })
  expect(state.writes).toHaveLength(1)
})

test("invalid, unsafe, duplicate, and ambiguous IDs cannot enter the draft", async ({ page }) => {
  const state = await chatAccessFixture(page)
  const input = page.getByRole("textbox", { name: "Telegram ID to approve" })
  await action(page, "Revoke access for ID -101").click()
  for (const value of ["0", "42,43", "4.2", "9007199254740992", "1e3", "0x20", "42", "-101"]) {
    await input.fill(value)
    await action(page, "Review approval").click()
    await expect(input).toBeFocused()
    await expect(input).toHaveAttribute("aria-invalid", "true")
    await expect(input).toHaveAccessibleDescription(
      ["42", "-101"].includes(value) ? /already approved/ : /non-zero whole-number/,
    )
    await expect(page.getByRole("alertdialog")).toHaveCount(0)
  }
  await action(page, "Clear ID input").click()
  await expect(input).toHaveAttribute("aria-invalid", "false")
  await expect(row(page, -101)).toContainText("Draft: Revoked")
  expect(state.writes).toEqual([])
})

test("legacy Access links focus approval input on load, reload and history", async ({ page }) => {
  const state = await chatAccessFixture(page, { href: "/?section=Access&chat=42&existing=1" })
  const input = page.getByLabel("Telegram ID to approve", { exact: true })
  await expect(input).toBeFocused()
  await expect(page.getByRole("heading", { name: "Chats", exact: true })).toBeVisible()
  await expect(state.table.locator("code")).toHaveText("42")
  await page.reload()
  await expect(input).toBeFocused()
  await navigate(page, "Model providers")
  await page.goBack()
  await expect(input).toBeFocused()
  expect(new URL(page.url()).searchParams.get("existing")).toBe("1")
  expect(state.writes).toEqual([])
})

test("direct access anchors preserve the selected ID and unfinished input across sections", async ({
  page,
}) => {
  const state = await chatAccessFixture(page, {
    href: "/?section=Chats&chat=42#chat-access-management",
  })
  await expect(page.locator("#chat-access-management")).toBeFocused()
  const input = page.getByLabel("Telegram ID to approve", { exact: true })
  await expect(state.table.locator("code")).toHaveText("42")
  await input.fill("-246")
  await navigate(page, "Model providers")
  await action(page, "Continue editing: Chat access — Telegram ID to approve").click()
  await expect(input).toBeFocused()
  await expect(input).toHaveValue("-246")
  await expect(state.table.locator("code")).toHaveText("42")
  expect(state.writes).toEqual([])
})
