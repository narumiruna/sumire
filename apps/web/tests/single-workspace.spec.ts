import { expect, type Locator, type Page, test } from "@playwright/test"
import { adminFixture, basePolicy, inventory, navigate } from "./admin-fixture.js"

const chats = [
  { id: 42, name: "Fixture chat", type: "private" },
  { id: 43, name: "Fixture pending chat", type: "private" },
  { id: -100, name: "Fixture group", type: "supergroup" },
  { id: -101, name: "Fixture channel", type: "channel" },
]

async function fixture(page: Page) {
  const requests = await adminFixture(page)
  const policy = {
    ...basePolicy,
    models: ["fixture/test", "fixture/other"],
  }
  // Keep the bot configured and allow one local model draft. All routes still reject writes.
  await page.route("**/api/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (!["/api/chats", "/api/settings", "/api/inventory"].includes(url.pathname)) {
      await route.fallback()
      return
    }
    requests.push(`${request.method()} ${url.pathname}`)
    expect(request.method()).toBe("GET")
    if (url.pathname === "/api/settings") {
      await route.fulfill({ json: { revision: 1, applied: 1, status: "applied", policy } })
    } else if (url.pathname === "/api/inventory") {
      await route.fulfill({
        json: {
          ...inventory,
          providers: inventory.providers.map((provider) => ({ ...provider, configured: true })),
        },
      })
    } else {
      const id = url.searchParams.get("id")
      const query = (url.searchParams.get("q") ?? "").trim().toLowerCase()
      const offset = Number(url.searchParams.get("offset") ?? 0)
      await route.fulfill({
        json:
          id === null
            ? chats
                .filter(
                  (chat) => chat.name.toLowerCase().includes(query) || String(chat.id) === query,
                )
                .slice(offset, offset + 100)
            : chats.filter((chat) => String(chat.id) === id),
      })
    }
  })
  await page.reload()
  await expect(page.getByRole("table", { name: "Chat access" })).toContainText("Fixture chat")
  return requests
}

async function bounds(locator: Locator) {
  await expect(locator).toBeVisible()
  const box = await locator.boundingBox()
  if (!box) throw new Error(`Missing geometry for ${locator}`)
  return box
}

async function expectActionSize(locator: Locator) {
  const box = await bounds(locator)
  expect(box.height).toBeGreaterThanOrEqual(44)
  expect(box.width).toBeGreaterThanOrEqual(44)
}

async function expectNoOverflow(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        document.body.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
}

function expectNoWrites(requests: string[]) {
  expect(requests.filter((request) => !request.startsWith("GET "))).toEqual([])
}

for (const width of [1440, 851, 850, 390, 320]) {
  test.describe(`${width}px single chat workspace`, () => {
    test.use({ viewport: { width, height: width === 1440 ? 900 : 844 } })

    test("one table exposes only approved rows and actions, with no chat configuration", async ({
      page,
    }, info) => {
      const requests = await fixture(page)
      const table = page.getByRole("table", { name: "Chat access" })
      await expect(page.getByRole("table")).toHaveCount(1)
      await expect(table.getByRole("columnheader")).toHaveCount(4)
      await expect(table.locator("thead th[scope=col]")).toHaveCount(4)
      await expect(table.locator("tbody tr")).toHaveCount(3)
      await expect(table).not.toContainText("Fixture pending chat")
      await expect(page.getByRole("tablist")).toHaveCount(0)
      await expect(page.getByRole("combobox", { name: "Bot model" })).toHaveCount(0)
      await expect(page.getByRole("button", { name: "Chat actions" })).toHaveCount(0)
      for (const { id, name } of chats.filter((chat) => chat.id !== 43)) {
        const row = table.getByRole("row").filter({ hasText: name })
        await expect(row).toContainText(String(id))
        for (const label of ["Pause ID", "Revoke access for ID"]) {
          const action = row.getByRole("button", { name: `${label} ${id}`, exact: true })
          await expectActionSize(action)
          await action.focus()
          await expect(action).toBeInViewport()
          await expectNoOverflow(page)
        }
      }
      await page.screenshot({ path: info.outputPath("chat-access.png"), fullPage: true })
      expectNoWrites(requests)
    })

    test("Back preserves search and drafts without exposing unapproved metadata", async ({
      page,
    }) => {
      const requests = await fixture(page)
      const search = page.getByRole("searchbox", { name: "Search chats" })
      await search.fill("fixture group")
      const rows = page.getByRole("table").locator("tbody tr")
      await expect(rows).toHaveCount(1)
      const pause = page.getByRole("button", { name: "Pause ID -100", exact: true })
      await pause.press("Enter")
      await navigate(page, "Model providers")
      await page.getByRole("combobox", { name: "Bot model", exact: true }).click()
      await page.getByRole("option", { name: /Other/ }).click()
      await page.goBack()
      await expect(search).toHaveValue("fixture group")
      await expect(rows).toHaveCount(1)
      await expect(rows).toContainText("Fixture group")
      await page
        .getByRole("button", { name: "Undo changes for ID -100", exact: true })
        .press("Space")
      await expect(pause).toBeVisible()
      await search.fill("43")
      await expect(page.getByText("Fixture pending chat", { exact: true })).toHaveCount(0)
      await page.goForward()
      await expect(page.getByRole("combobox", { name: "Bot model", exact: true })).toContainText(
        "Other",
      )
      await expect(page.locator(".changes-bar")).toBeVisible()
      await expectNoOverflow(page)
      expectNoWrites(requests)
    })
  })
}

for (const width of [1440, 390]) {
  test(`keyboard approval and row actions share one review at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const requests = await fixture(page)
    const pause = page.getByRole("button", { name: "Pause ID 42", exact: true })
    await pause.focus()
    await page.keyboard.press("Tab")
    await expect(
      page.getByRole("button", { name: "Revoke access for ID 42", exact: true }),
    ).toBeFocused()
    await page.keyboard.press("Shift+Tab")
    await expect(pause).toBeFocused()
    await page.keyboard.press("Enter")
    const id = page.getByRole("textbox", { name: "Telegram ID to approve" })
    await id.fill("43")
    await id.press("Enter")
    const review = page.getByRole("alertdialog")
    await expect(review).toContainText("42")
    await expect(review).toContainText("43")
    await page.keyboard.press("Escape")
    await expect(review).toBeHidden()
    await expect(page.getByRole("row").filter({ hasText: "Fixture pending chat" })).toBeVisible()
    for (const id of [43, 42])
      await page
        .getByRole("button", { name: `Undo changes for ID ${id}`, exact: true })
        .press("Enter")
    await expect(page.getByRole("table")).not.toContainText("Fixture pending chat")
    await expect(page.locator(".changes-bar")).toHaveCount(0)
    await expectNoOverflow(page)
    expectNoWrites(requests)
  })
}

for (const activation of ["ControlOrMeta+Enter", "Shift+Enter", "ControlOrMeta+click"]) {
  test(`conversation log navigation link preserves native ${activation} activation`, async ({
    page,
  }) => {
    await fixture(page)
    const records = page.getByRole("link", { name: "Conversation logs", exact: true })
    const href = await records.getAttribute("href")
    if (!href) throw new Error("Missing conversation records link")
    const url = new URL(href, page.url()).href
    // The new tab is a synthetic document, never a live bot/provider session.
    await page.context().route(url, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Fixture records</title><h1>Fixture records</h1>",
      }),
    )
    await records.focus()
    const popupWait = page.context().waitForEvent("page")
    if (activation === "ControlOrMeta+click") await records.click({ modifiers: ["ControlOrMeta"] })
    else await records.press(activation)
    const popup = await popupWait
    await expect(popup).toHaveURL(url)
    await popup.waitForLoadState()
    await expect(popup.getByRole("heading", { name: "Fixture records" })).toBeVisible()
    await expect(page.locator("#current-section-heading")).toHaveText("Chats")
    await popup.close()
  })
}
