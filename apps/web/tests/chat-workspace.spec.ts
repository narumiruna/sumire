import { initialPolicy } from "@narumitw/sumire-policy"
import { expect, test } from "@playwright/test"
import { chatAccessFixture } from "./chat-access-fixture.js"

const groupId = -1001234567890123
const longName = "🌸🧑🏽‍💻 管理員測試超級群組 日本語と中文 🚀 ".repeat(6).trim()
const chats = [
  { id: groupId, name: longName, type: "supergroup" },
  ...Array.from({ length: 101 }, (_, index) => ({
    id: index + 1,
    name: `Member ${index + 1}`,
    type: "private",
  })),
]
const policy = {
  ...initialPolicy(),
  groups: [groupId],
  privateUsers: chats.slice(1).map(({ id }) => id),
}

for (const width of [1440, 851, 850, 390, 320]) {
  test(`one table preserves full IDs and actions without horizontal scrolling at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 800 })
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(error.message))
    const { table, writes, directoryReads } = await chatAccessFixture(page, { chats, policy })
    await expect(table.getByRole("rowheader")).toHaveCount(20)
    await expect(table.getByRole("rowheader").first()).toContainText(longName)
    const id = table.locator("code").first()
    await expect(id).toHaveText(String(groupId))
    expect(await id.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    const scroll = page.locator(".chat-access-scroll")
    await scroll.focus()
    await expect(scroll).toBeFocused()
    const bounds = await scroll.evaluate((el) => ({
      width: el.clientWidth,
      height: el.clientHeight,
      scrollHeight: el.scrollHeight,
      scrollWidth: el.scrollWidth,
    }))
    expect(bounds.height).toBeLessThan(800)
    expect(bounds.scrollHeight).toBeGreaterThan(bounds.height)
    expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.width)
    await expect(table.getByRole("columnheader")).toHaveCount(4)
    for (const index of [0, 10, 19]) {
      const entry = table.locator("tbody tr").nth(index)
      const button = entry.getByRole("button").last()
      await button.scrollIntoViewIfNeeded()
      await expect(button).toBeInViewport({ ratio: 1 })
      const buttonBox = await button.boundingBox()
      const actionsBox = await entry.getByRole("cell").last().boundingBox()
      const name = await entry.getByRole("rowheader").boundingBox()
      const status = await entry.getByText("Saved: Enabled", { exact: true }).boundingBox()
      if (!buttonBox || !actionsBox || !name || !status) throw new Error("Missing row geometry")
      if (width === 1440) {
        await expect(table.getByRole("columnheader").last()).toBeInViewport()
        expect(status.x).toBeGreaterThanOrEqual(name.x + name.width)
        expect(actionsBox.x).toBeGreaterThanOrEqual(status.x + status.width)
      } else {
        expect(status.y).toBeGreaterThanOrEqual(name.y + name.height)
        expect(actionsBox.y).toBeGreaterThanOrEqual(status.y + status.height)
      }
      expect(buttonBox.width).toBeGreaterThanOrEqual(44)
      expect(buttonBox.height).toBeGreaterThanOrEqual(44)
      expect(buttonBox.x).toBeGreaterThanOrEqual(actionsBox.x)
      expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(actionsBox.x + actionsBox.width + 1)
      expect(buttonBox.y).toBeGreaterThanOrEqual(actionsBox.y)
      expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(
        actionsBox.y + actionsBox.height + 1,
      )
    }
    const next = page.getByRole("button", { name: "Next", exact: true })
    await next.click()
    await expect(table.locator("code").first()).toHaveText("20")
    await expect(page.getByText("Page 2", { exact: true })).toBeVisible()
    await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBe(0)
    await page.getByRole("button", { name: "Previous", exact: true }).click()
    await expect(table.locator("code").first()).toHaveText(String(groupId))
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(directoryReads).toEqual(["?offset=0", "?offset=100"])
    expect(writes).toEqual([])
    expect(errors).toEqual([])
    if (width === 1440 || width === 390)
      await page.screenshot({
        path: testInfo.outputPath(`chat-table-${width}.png`),
        fullPage: true,
      })
  })
}

test("large settings errors do not hide table controls or block short-screen scrolling", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 600 })
  const { table, writes } = await chatAccessFixture(page, { chats, policy })
  await page.route("**/api/settings", (route) =>
    route.fulfill({ status: 500, json: { error: "Fixture API failure. ".repeat(300) } }),
  )
  await page.getByRole("button", { name: "Refresh settings" }).click()
  await expect(page.getByRole("alert")).toContainText("Fixture API failure.")
  expect(
    await table.evaluate((el) => el.getBoundingClientRect().top + window.scrollY),
  ).toBeGreaterThan(600)
  const button = table.getByRole("button").last()
  await button.scrollIntoViewIfNeeded()
  await expect(button).toBeInViewport({ ratio: 1 })
  await page.getByRole("button", { name: "Next", exact: true }).click()
  await expect(table.locator("code").first()).toHaveText("20")
  await page.unroute("**/api/settings")
  await page.getByRole("button", { name: "Refresh settings" }).click()
  await expect(page.getByRole("alert")).toHaveCount(0)
  expect(writes).toEqual([])
})

test("metadata failure on a later page keeps earlier names and permits ID-only edits and retry", async ({
  page,
}) => {
  const secondPage = { ...policy, privateUsers: [101] }
  const { table, writes } = await chatAccessFixture(page, { chats, policy: secondPage })
  await expect(table).toContainText("Member 101")
  await page.route(
    "**/api/chats?offset=100",
    (route) => route.fulfill({ status: 403, json: { error: "Forbidden" } }),
    { times: 1 },
  )
  await page.reload()
  await expect(page.getByRole("alert")).toContainText("Permission denied")
  await expect(table).toContainText(longName)
  await expect(table).not.toContainText("Member 101")
  await expect(table.getByRole("rowheader").last()).toContainText("Unnamed chat101")
  await table.getByRole("button", { name: "Pause ID 101" }).click()
  await page.getByRole("button", { name: "Retry chat metadata" }).click()
  await expect(table).toContainText("Member 101")
  await expect(table).toContainText("Draft: Paused")
  await expect(page.getByRole("alert")).toHaveCount(0)
  expect(writes).toEqual([])
})

test("late directory reads cannot replace fresh names even at the same policy revision", async ({
  page,
}) => {
  const { table, writes } = await chatAccessFixture(page)
  await expect(table).toContainText("Alice")
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  let completed!: () => void
  const finished = new Promise<void>((resolve) => {
    completed = resolve
  })
  await page.route(
    "**/api/chats?*",
    async (route) => {
      await pending
      try {
        await route.fulfill({ json: [{ id: 42, name: "Stale name", type: "private" }] })
      } finally {
        completed()
      }
    },
    { times: 1 },
  )
  const read = page.waitForRequest("**/api/chats?*")
  await page.reload()
  await read
  await expect(table).toContainText("Unnamed chat")
  await page.getByRole("button", { name: "Refresh settings" }).click()
  await expect(table).toContainText("Alice")
  release()
  await finished
  await expect(table).not.toContainText("Stale name")
  expect(writes).toEqual([])
})

test("metadata session expiry signs out instead of leaving approval controls available", async ({
  page,
}) => {
  const { table, writes } = await chatAccessFixture(page)
  await expect(table).toContainText("Alice")
  await page.route("**/api/chats?*", (route) =>
    route.fulfill({ status: 401, json: { error: "Expired" } }),
  )
  await page.reload()
  await expect(page.getByRole("button", { name: "Sign in with passkey" })).toBeVisible()
  await expect(page.getByRole("alert")).toContainText("Administrator session expired")
  await expect(table).toHaveCount(0)
  await expect(page.locator("#access-id-input")).toHaveCount(0)
  expect(writes).toEqual([])
})

test("the table follows language changes without resetting a filtered draft or refetching metadata", async ({
  page,
}) => {
  const { table, directoryReads, writes } = await chatAccessFixture(page)
  const search = page.getByRole("searchbox")
  await search.fill("Alice")
  await table.getByRole("button", { name: "Pause ID 42" }).click()
  for (const [locale, title, searchLabel, paused, undo] of [
    ["zh-TW", "聊天存取權限", "搜尋聊天", "草稿：暫停", "復原 ID 42 的變更"],
    ["ja", "チャットアクセス", "チャットを検索", "下書き：一時停止", "ID 42 の変更を元に戻す"],
    ["en", "Chat access", "Search chats", "Draft: Paused", "Undo changes for ID 42"],
  ] as const) {
    await page.locator(".language-selector select").selectOption(locale)
    await expect(table).toHaveAccessibleName(title)
    await expect(search).toHaveAccessibleName(searchLabel)
    await expect(search).toHaveValue("Alice")
    await expect(table.getByRole("rowheader")).toContainText("Alice42")
    await expect(table).toContainText(paused)
    await expect(table.getByRole("button", { name: undo })).toBeVisible()
  }
  expect(directoryReads).toEqual(["?offset=0"])
  expect(writes).toEqual([])
})
