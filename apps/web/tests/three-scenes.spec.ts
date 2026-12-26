import type {
  ThreeSceneAdminRow,
  ThreeSceneList,
  ThreeSceneVisibilityInput,
} from "@narumitw/sumire-contracts/three-scenes"
import { expect, type Page, test } from "@playwright/test"
import { adminFixture, navigate, openDisclosure } from "./admin-fixture.js"

function scene(
  digit: string,
  title: string,
  status: ThreeSceneAdminRow["status"] = "published",
): ThreeSceneAdminRow {
  const id = digit.repeat(32)
  return {
    id,
    title,
    status,
    visibilityRevision: 1,
    createdAt: "2026-11-29T07:18:00.000Z",
    updatedAt: "2026-11-30T07:18:00.000Z",
    url: `https://scenes.example.test/three/${id}`,
  }
}

const cursor = (id: string) => `fixture_${id}`

async function fixture(page: Page, items: ThreeSceneAdminRow[], limit = 2) {
  const otherRequests = await adminFixture(page)
  const state = {
    otherRequests,
    reads: [] as string[],
    writes: [] as { id: string; input: ThreeSceneVisibilityInput }[],
    expired: false,
    readFails: false,
  }
  await page.route("**/api/three-scenes**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const method = request.method()
    if (state.expired) {
      await route.fulfill({ status: 401, json: { error: "Expired" } })
      return
    }
    if (method === "GET") {
      expect(url.pathname).toBe("/api/three-scenes")
      expect(request.headers()["x-csrf-token"]).toBeUndefined()
      state.reads.push(url.search)
      if (state.readFails) {
        await route.fulfill({ status: 503, json: { error: "Unavailable" } })
        return
      }
      const q = url.searchParams.get("q")?.toLowerCase() ?? ""
      const status = url.searchParams.get("status")
      const after = url.searchParams.get("cursor")
      const ordered = [...items].sort(
        (a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id),
      )
      const start = after ? ordered.findIndex((item) => cursor(item.id) === after) + 1 : 0
      if (after) expect(start).toBeGreaterThan(0)
      const matches = ordered
        .slice(start)
        .filter(
          (item) =>
            (!status || status === item.status) &&
            (item.title.toLowerCase().includes(q) || item.id.includes(q)),
        )
      const next = matches[limit - 1]
      await route.fulfill({
        json: {
          items: matches.slice(0, limit),
          hasScenes: items.length > 0,
          ...(next && matches.length > limit ? { next: cursor(next.id) } : {}),
        } satisfies ThreeSceneList,
      })
      return
    }
    expect(method).toBe("PUT")
    expect(request.headers()["x-csrf-token"]).toBe("fixture")
    const id = url.pathname.split("/")[3] ?? ""
    expect(url.pathname).toBe(`/api/three-scenes/${id}/visibility`)
    const target = items.find((item) => item.id === id)
    expect(target).toBeDefined()
    const input = request.postDataJSON() as ThreeSceneVisibilityInput
    state.writes.push({ id, input })
    if (!target || target.visibilityRevision !== input.expectedVisibilityRevision) {
      await route.fulfill({ status: 409, json: { error: "Stale" } })
      return
    }
    target.status = input.status
    target.visibilityRevision++
    target.updatedAt = new Date(Date.parse(target.updatedAt) + 1000).toISOString()
    await route.fulfill({ json: target })
  })
  return state
}

async function pauseNextRead(page: Page) {
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(
    "**/api/three-scenes",
    async (route) => {
      await gate
      await route.fallback()
    },
    { times: 1 },
  )
  return release
}

const results = (page: Page) => page.getByRole("region", { name: "Scene results", exact: true })
const titles = (page: Page) => results(page).getByRole("rowheader")
const statusFilter = (page: Page, name: string) =>
  page
    .getByRole("group", { name: "Filter scenes by status" })
    .getByRole("button", { name, exact: true })
const refresh = (page: Page) => page.getByRole("button", { name: "Refresh scenes", exact: true })
const action = (page: Page, name: "Publish" | "Unpublish") =>
  results(page).getByRole("button", { name, exact: true })
const visibility = (page: Page, title: string) =>
  page.getByRole("alertdialog", { name: title, exact: true })

test("searches title and ID, filters on the server, and refreshes only the current scene page", async ({
  page,
}) => {
  const oldest = scene("a", "Earlier garden")
  const second = scene("b", "Small house")
  const hidden = scene("c", "Hidden garden", "unpublished")
  const newest = scene("d", "Newest garden")
  const state = await fixture(page, [oldest, newest, hidden, second])
  await navigate(page, "Tool permissions")
  await openDisclosure(page, "Approve an exact tool name")
  const draft = page.locator("#tool-input")
  await draft.fill("unfinished_tool")
  expect(state.reads).toEqual([])
  await navigate(page, "3D scenes")
  await expect(page).toHaveURL(/\?section=3D\+scenes$/)
  await expect(page.getByRole("heading", { name: "3D scenes", exact: true })).toBeFocused()
  await expect(titles(page)).toHaveText([newest.title + newest.id, hidden.title + hidden.id])
  await expect(action(page, "Unpublish")).toHaveAccessibleDescription(newest.title)
  await expect(action(page, "Publish")).toHaveAccessibleDescription(hidden.title)
  await expect(results(page).locator('[aria-haspopup="menu"]')).toHaveCount(0)
  await expect(statusFilter(page, "All")).toHaveAttribute("aria-pressed", "true")
  const searchbox = page.getByRole("searchbox", { name: "Search by title or ID", exact: true })
  await searchbox.fill("  GARDEN  ")
  await searchbox.press("Enter")
  await expect.poll(() => state.reads.at(-1)).toBe("?q=GARDEN")
  await statusFilter(page, "Published").press("Space")
  await expect(titles(page)).toHaveText([newest.title + newest.id, oldest.title + oldest.id])
  await statusFilter(page, "All").click()
  const next = page.getByRole("button", { name: "Next page", exact: true })
  const previous = page.getByRole("button", { name: "Previous page", exact: true })
  await expect(next).toBeEnabled()
  await next.press("Enter")
  await expect(titles(page)).toHaveText([oldest.title + oldest.id])
  await expect(next).toBeDisabled()
  const otherRequests = [...state.otherRequests]
  oldest.title = "Renamed garden"
  await refresh(page).press("Enter")
  await expect(titles(page)).toHaveText([oldest.title + oldest.id])
  expect(state.otherRequests).toEqual(otherRequests)
  await previous.press("Enter")
  await expect(titles(page)).toHaveCount(2)
  await expect(previous).toBeDisabled()
  await searchbox.fill(second.id)
  await page.getByRole("button", { name: "Search", exact: true }).click()
  await expect(titles(page)).toHaveText([second.title + second.id])
  await expect(titles(page)).toHaveAccessibleName(second.title)
  expect(state.reads).toEqual([
    "",
    "?q=GARDEN",
    "?q=GARDEN&status=published",
    "?q=GARDEN",
    `?q=GARDEN&cursor=${cursor(hidden.id)}`,
    `?q=GARDEN&cursor=${cursor(hidden.id)}`,
    "?q=GARDEN",
    `?q=${second.id}`,
  ])
  expect(state.writes).toEqual([])
  await navigate(page, "Tool permissions")
  await expect(draft).toHaveValue("unfinished_tool")
})

test("announces loading, no scenes, no matches, and read failure", async ({ page }) => {
  const items: ThreeSceneAdminRow[] = []
  const state = await fixture(page, items)
  const release = await pauseNextRead(page)
  try {
    await navigate(page, "3D scenes")
    await expect(
      results(page).getByRole("status").filter({ hasText: "Loading scenes…" }),
    ).toBeVisible()
    release()
    await expect(
      results(page).getByRole("status").filter({ hasText: "No scenes yet." }),
    ).toBeVisible()
    items.push(scene("a", "A house"))
    await statusFilter(page, "Unpublished").click()
    await expect(
      results(page).getByRole("status").filter({ hasText: "No scenes match" }),
    ).toBeVisible()
    state.readFails = true
    await refresh(page).click()
    await expect(
      results(page).getByRole("alert").filter({ hasText: "Could not load scenes" }),
    ).toBeVisible()
    state.readFails = false
    await statusFilter(page, "All").click()
    await expect(titles(page)).toHaveAccessibleName(items[0]?.title ?? "")
  } finally {
    release()
  }
})

test("opens and copies a public link, confirms visibility changes, and restores focus", async ({
  page,
  context,
}) => {
  const house = scene("a", "A house")
  const state = await fixture(page, [house])
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await context.route(house.url, (route) =>
    route.fulfill({ body: "Public scene", contentType: "text/plain" }),
  )
  await navigate(page, "3D scenes")

  const open = page.getByRole("link", { name: "Open A house in a new tab", exact: true })
  const [popup] = await Promise.all([page.waitForEvent("popup"), open.click()])
  await expect(popup).toHaveURL(house.url)
  await expect(popup.getByText("Public scene")).toBeVisible()
  expect(await popup.evaluate(() => window.opener === null)).toBe(true)
  await popup.close()
  const copy = page.getByRole("button", { name: "Copy link to A house", exact: true })
  await copy.press("Enter")
  await expect(
    results(page).getByRole("status").filter({ hasText: "Copied the link to A house." }),
  ).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(house.url)
  await expect(copy).toBeFocused()
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", {
      value: () => Promise.reject(new Error("Denied")),
    })
  })
  await copy.press("Enter")
  await expect(
    results(page).getByRole("alert").filter({ hasText: "Could not copy the link" }),
  ).toBeVisible()

  const hide = visibility(page, "Unpublish A house?")
  const unpublish = action(page, "Unpublish")
  await page.keyboard.press("Tab")
  await expect(unpublish).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(hide).toContainText("People with this URL will no longer be able to open the scene.")
  await expect(hide.getByRole("button", { name: "Cancel", exact: true })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(hide).toHaveCount(0)
  await expect(unpublish).toBeFocused()
  expect(state.writes).toEqual([])
  await expect(open).toBeVisible()

  await unpublish.press("Space")
  const release = await pauseNextRead(page)
  try {
    await hide.getByRole("button", { name: "Unpublish", exact: true }).press("Enter")
    await expect(unpublish).toBeFocused()
    await expect(unpublish).toBeDisabled()
    await page.keyboard.press("Enter")
    await expect(hide).toHaveCount(0)
  } finally {
    release()
  }
  await expect(
    results(page).getByRole("status").filter({ hasText: "Unpublished A house." }),
  ).toBeVisible()
  await expect(results(page).getByRole("cell", { name: "Unpublished", exact: true })).toBeVisible()
  await expect(open).toHaveCount(0)
  await expect(copy).toHaveCount(0)
  await expect(action(page, "Publish")).toBeFocused()

  await statusFilter(page, "Unpublished").click()
  const restore = visibility(page, "Restore publication of A house?")
  await action(page, "Publish").press("Enter")
  await expect(restore).toContainText(
    "Anyone with the existing URL will be able to view the scene again.",
  )
  await restore.getByRole("button", { name: "Restore publication", exact: true }).click()
  await expect(
    results(page).getByRole("status").filter({ hasText: "Restored publication of A house." }),
  ).toBeVisible()
  await expect(titles(page)).toHaveCount(0)
  await expect(results(page).getByRole("heading", { name: "Scene results" })).toBeFocused()
  await statusFilter(page, "Published").click()
  await expect(open).toHaveAttribute("href", house.url)
  expect(state.writes).toEqual([
    { id: house.id, input: { status: "unpublished", expectedVisibilityRevision: 1 } },
    { id: house.id, input: { status: "published", expectedVisibilityRevision: 2 } },
  ])
})

test("rejects stale visibility changes without retrying the PUT", async ({ page }) => {
  const house = scene("a", "A house")
  const state = await fixture(page, [house])
  await navigate(page, "3D scenes")
  await expect(titles(page)).toHaveAccessibleName(house.title)
  house.visibilityRevision++
  house.status = "unpublished"
  await action(page, "Unpublish").click()
  await visibility(page, "Unpublish A house?")
    .getByRole("button", { name: "Unpublish", exact: true })
    .click()
  await expect(
    results(page).getByRole("alert").filter({ hasText: "visibility has changed" }),
  ).toBeVisible()
  await expect(action(page, "Unpublish")).toBeFocused()
  expect(state.writes).toEqual([
    { id: house.id, input: { status: "unpublished", expectedVisibilityRevision: 1 } },
  ])
  await refresh(page).click()
  await expect(results(page).getByRole("cell", { name: "Unpublished", exact: true })).toBeVisible()
  expect(state.writes).toHaveLength(1)
})

test("localizes navigation, list headers, action names, and dates without a new read", async ({
  page,
}) => {
  const house = scene("a", "A house")
  const hidden = scene("b", "Garden", "unpublished")
  const state = await fixture(page, [house, hidden])
  await navigate(page, "3D scenes")
  await expect(titles(page)).toHaveText([hidden.title + hidden.id, house.title + house.id])
  const url = page.url()
  const language = page.locator(".language-selector select")
  for (const [locale, heading, listHeading, search, status, copy, unpublish, publish] of [
    [
      "ja",
      "3D シーン",
      "シーンの一覧",
      "タイトルまたは ID で検索",
      "公開中",
      "リンクをコピー：A house",
      "非公開にする",
      "公開する",
    ],
    [
      "zh-TW",
      "3D 場景",
      "場景清單",
      "按標題或 ID 搜尋",
      "已發布",
      "複製連結：「A house」",
      "取消發布",
      "發布",
    ],
    [
      "en",
      "3D scenes",
      "Scene results",
      "Search by title or ID",
      "Published",
      "Copy link to A house",
      "Unpublish",
      "Publish",
    ],
  ] as const) {
    await language.selectOption(locale)
    await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible()
    await expect(page.getByRole("link", { name: heading, exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    )
    await expect(page.getByRole("searchbox", { name: search, exact: true })).toBeVisible()
    const table = page.getByRole("table", { name: listHeading, exact: true })
    await expect(table.getByRole("cell", { name: status, exact: true })).toBeVisible()
    await expect(table.getByRole("button", { name: copy, exact: true })).toBeVisible()
    await expect(table.getByRole("button", { name: unpublish, exact: true })).toHaveText(unpublish)
    await expect(table.getByRole("button", { name: publish, exact: true })).toHaveText(publish)
    const dates = await page.evaluate(
      ({ locale, createdAt, updatedAt }) => {
        const format = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" })
        return [createdAt, updatedAt].map((date) => format.format(new Date(date)))
      },
      { locale, createdAt: house.createdAt, updatedAt: house.updatedAt },
    )
    await expect(table.locator("time")).toHaveText([...dates, ...dates])
    expect(page.url()).toBe(url)
  }
  expect(state.reads).toEqual([""])
})

for (const textSize of [16, 32]) {
  test(`fits a 320px viewport with ${textSize}px text and mobile labels`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 })
    const longTitle = "LongTitle".repeat(12)
    const house = scene("a", longTitle)
    await fixture(page, [house])
    if (textSize > 16) {
      const client = await page.context().newCDPSession(page)
      await client.send("Page.setFontSizes", { fontSizes: { standard: textSize } })
      await expect(page.locator(".radix-themes").first()).toHaveCSS("font-size", `${textSize}px`)
    }
    await navigate(page, "3D scenes")
    await expect(
      page.getByRole("button", { name: "Sections · 3D scenes", exact: true }),
    ).toBeFocused()
    const table = page.getByRole("table", { name: "Scene results", exact: true })
    const rowHeader = table.getByRole("rowheader", { name: longTitle, exact: true })
    await expect(rowHeader).toHaveAttribute("scope", "row")
    await expect(rowHeader).toHaveAccessibleDescription(house.id)
    const row = rowHeader.locator("..")
    const rowId = await rowHeader.getAttribute("id")
    const mobileLabels = ["Status", "Created", "Last updated", "Actions"]
    await expect(table.getByRole("columnheader")).toHaveText(["Scene", ...mobileLabels])
    for (const [index, name] of mobileLabels.entries()) {
      const header = table.getByRole("columnheader", { name, exact: true })
      await expect(header).toHaveAttribute("scope", "col")
      const cell = row.getByRole("cell").nth(index)
      await expect(cell.getByText(name, { exact: true })).toBeVisible()
      await expect(cell).toHaveAttribute("headers", `${rowId} ${await header.getAttribute("id")}`)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const unpublish = action(page, "Unpublish")
    await expect(unpublish).toHaveText("Unpublish")
    await unpublish.press("Enter")
    const cancel = visibility(page, `Unpublish ${house.title}?`).getByRole("button", {
      name: "Cancel",
      exact: true,
    })
    await expect(cancel).toBeFocused()
    await cancel.press("Enter")
    await expect(unpublish).toBeFocused()
  })
}

for (const operation of ["list", "visibility"] as const) {
  test(`a 401 during ${operation} clears the scene UI and returns to sign-in`, async ({ page }) => {
    const house = scene("a", "A house")
    const state = await fixture(page, [house])
    await navigate(page, "3D scenes")
    await expect(titles(page)).toHaveAccessibleName(house.title)
    state.expired = true
    if (operation === "list") await refresh(page).click()
    else {
      await action(page, "Unpublish").press("Enter")
      await visibility(page, "Unpublish A house?")
        .getByRole("button", { name: "Unpublish", exact: true })
        .click()
    }
    await expect(
      page.getByRole("button", { name: "Sign in with passkey", exact: true }),
    ).toBeVisible()
    await expect(page.getByRole("alert")).toContainText("Administrator session expired.")
    await expect(results(page)).toHaveCount(0)
    await expect(page.getByRole("alertdialog")).toHaveCount(0)
  })
}
