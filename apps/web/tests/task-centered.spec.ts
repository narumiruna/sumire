import type { Inventory, Snapshot } from "@narumitw/sumire-contracts"
import { initialPolicy } from "@narumitw/sumire-policy"
import { expect, type Page, test } from "@playwright/test"
import { navigate } from "./admin-fixture.js"
import { contrast } from "./contrast.js"

function data(count = 17) {
  const chats = Array.from({ length: count }, (_, index) => ({
    id: index + 42,
    name: `Fixture chat ${index + 1}`,
    type: "private",
  }))
  const policy = initialPolicy()
  policy.privateUsers = chats.map((chat) => chat.id)
  policy.models = ["fixture/test"]
  policy.model = "fixture/test"
  const snapshot: Snapshot = { revision: 1, applied: 1, status: "applied", policy, epoch: 1 }
  const inventory: Inventory = {
    tools: [],
    mcp: [],
    providers: [
      {
        id: "fixture",
        name: "Fixture",
        configured: true,
        apiKey: true,
        oauth: false,
        models: [{ id: "test", name: "Test", thinking: ["off"], reasoning: false, image: false }],
      },
    ],
  }
  return { chats, snapshot, inventory }
}
type FixtureData = ReturnType<typeof data>
async function fixture(page: Page, state = data(), url = "/") {
  const methods: string[] = []
  await page.route("**/api/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url())
    methods.push(request.method())
    if (request.method() !== "GET") {
      expect(path.pathname).toBe("/api/settings")
      expect(request.method()).toBe("PUT")
      state.snapshot.policy = request.postDataJSON().policy
      state.snapshot.revision++
      state.snapshot.applied = state.snapshot.revision
    }
    if (path.pathname === "/api/chats") {
      const id = path.searchParams.get("id")
      const query = path.searchParams.get("q")?.toLowerCase() ?? ""
      const offset = Number(path.searchParams.get("offset") ?? 0)
      return route.fulfill({
        json: id
          ? state.chats.filter((chat) => String(chat.id) === id)
          : state.chats
              .filter(
                (chat) => chat.name.toLowerCase().includes(query) || String(chat.id) === query,
              )
              .slice(offset, offset + 100),
      })
    }
    const responses: Record<string, unknown> = {
      "/api/session": { csrf: "fixture", actor: "42" },
      "/api/settings": state.snapshot,
      "/api/inventory": state.inventory,
      "/api/audit": [],
      "/api/imports": [],
    }
    await route.fulfill({ json: responses[path.pathname] ?? {} })
  })
  await page.goto(url)
  await expect(page.getByRole("heading", { name: "Chats", exact: true })).toBeVisible()
  await expect(page.locator("#save-status")).not.toContainText("Saving or checking")
  return { ...state, methods }
}
const scenarios: {
  name: string
  prepare(state: FixtureData): void
}[] = [
  {
    name: "unapproved",
    prepare: (state) => {
      state.snapshot.policy.privateUsers = []
    },
  },
  {
    name: "paused",
    prepare: (state) => {
      state.snapshot.policy.pausedChatIds = [42]
    },
  },
  {
    name: "missing model",
    prepare: (state) => {
      state.snapshot.policy.model = null
    },
  },
  {
    name: "missing authentication",
    prepare: (state) => {
      state.inventory.providers.forEach((provider) => {
        provider.configured = false
      })
    },
  },
  {
    name: "unknown provider",
    prepare: (state) => {
      state.inventory.providers = []
    },
  },
  {
    name: "application failed",
    prepare: (state) => {
      state.snapshot.status = "failed"
    },
  },
  {
    name: "application pending",
    prepare: (state) => {
      state.snapshot.applied = 0
    },
  },
  {
    name: "locally configured",
    prepare: () => {},
  },
]

for (const scenario of scenarios) {
  test(`Chat access reflects approval, not bot readiness: ${scenario.name}`, async ({ page }) => {
    const state = data(2)
    scenario.prepare(state)
    const { methods } = await fixture(page, state)
    const row = page
      .getByRole("row")
      .filter({ has: page.getByText("Fixture chat 1", { exact: true }) })
    if (scenario.name === "unapproved") {
      await expect(page.getByRole("textbox", { name: "Telegram ID to approve" })).toBeVisible()
      await expect(row).toHaveCount(0)
    } else {
      const action = row.getByRole("button", {
        name: scenario.name === "paused" ? "Resume ID 42" : "Pause ID 42",
        exact: true,
      })
      await expect(action).toBeVisible()
      await expect(row).not.toContainText(/fixture\/test|authentication|model|configured/i)
      await action.click()
      await expect(row.getByRole("button", { name: "Undo changes for ID 42" })).toBeVisible()
      await expect(page.getByRole("button", { name: "Pause ID 43" })).toBeVisible()
      await navigate(page, "Model providers")
      await expect(page.getByRole("combobox", { name: "Bot model", exact: true })).toBeVisible()
      await navigate(page, "Chats")
      await row.getByRole("button", { name: "Undo changes for ID 42" }).click()
      await expect(action).toBeVisible()
    }
    expect(methods.every((method) => method === "GET")).toBe(true)
  })
}

test("approval review and cancellation leave paused chats unchanged", async ({ page }) => {
  const state = data(3)
  state.snapshot.policy.privateUsers = [42, 43]
  state.snapshot.policy.pausedChatIds = [42]
  const { methods } = await fixture(page, state)
  await page.getByRole("textbox", { name: "Telegram ID to approve" }).fill("44")
  await page.getByRole("button", { name: "Review approval" }).click()
  const review = page.getByRole("alertdialog")
  await expect(review).toContainText("44")
  await review.getByRole("button", { name: "Cancel" }).click()
  expect(methods.every((method) => method === "GET")).toBe(true)
  await expect(page.getByRole("button", { name: "Resume ID 42" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Undo changes for ID 44" })).toBeVisible()
  const before = structuredClone(state.snapshot.policy)
  await page.getByRole("button", { name: "Review and save changes" }).click()
  await review.getByRole("button", { name: "Save changes", exact: true }).click()
  await expect.poll(() => state.snapshot.policy).toEqual({ ...before, privateUsers: [42, 43, 44] })
  await expect(page.getByRole("button", { name: "Pause ID 44" })).toBeVisible()
  expect(methods.filter((method) => method !== "GET")).toEqual(["PUT"])
})

for (const count of [0, 17, 20, 21, 99, 100, 101]) {
  test(`local pagination uses approved count for ${count} records`, async ({ page }) => {
    const offsets: number[] = []
    page.on("request", (request) => {
      const url = new URL(request.url())
      if (url.pathname === "/api/chats") offsets.push(Number(url.searchParams.get("offset") ?? 0))
    })
    const { methods } = await fixture(page, data(count))
    const previous = page.getByRole("button", { name: /^Previous/ })
    const next = page.getByRole("button", { name: /^Next/ })
    const rows = page
      .getByRole("table")
      .locator("tbody tr")
      .filter({ has: page.getByRole("button", { name: /^Pause ID / }) })
    await expect(rows).toHaveCount(Math.min(count, 20))
    if (count > 0) {
      await expect(rows.first()).toContainText("Fixture chat 1")
      if (count >= 100) await expect.poll(() => offsets).toEqual([0, 100])
    }
    if (count > 20) {
      await expect(previous).toBeDisabled()
      for (let i = 20; i < count; i += 20) {
        await next.click()
        await expect(rows).toHaveCount(Math.min(20, count - i))
        await expect(rows.first()).toContainText(`Fixture chat ${i + 1}`)
      }
      await expect(next).toBeDisabled()
      await previous.click()
      await expect(rows).toHaveCount(20)
      const search = page.getByRole("searchbox", { name: "Search chats" })
      await search.fill(String(count + 41))
      await expect(rows).toHaveCount(1)
      await expect(rows).toContainText(`Fixture chat ${count}`)
      expect(offsets).toEqual(count >= 100 ? [0, 100] : [0])
    }
    expect(methods.every((method) => method === "GET")).toBe(true)
  })
}

test("a later metadata failure still lets an administrator find an ID and retry", async ({
  page,
}) => {
  const state = data(101)
  const { methods } = await fixture(page, state)
  await expect(page.getByRole("table")).toContainText("Fixture chat 1")
  let fail = true
  await page.route("**/api/chats?*", async (route) => {
    if (fail && new URL(route.request().url()).searchParams.get("offset") === "100") {
      fail = false
      return route.fulfill({ status: 500, json: { error: "Metadata unavailable" } })
    }
    await route.fallback()
  })
  await page.reload()
  const retry = page.getByRole("button", { name: /Retry/i })
  await expect(retry).toBeVisible()
  await page.getByRole("searchbox", { name: "Search chats" }).fill("142")
  const row = page.getByRole("row").filter({ hasText: "142" })
  await expect(row.getByRole("button", { name: "Pause ID 142" })).toBeVisible()
  await retry.click()
  await expect(row).toContainText("Fixture chat 101")
  expect(methods.every((method) => method === "GET")).toBe(true)
})

for (const [width, height, zoom] of [
  [1440, 900, 1],
  [850, 900, 1],
  [390, 844, 1],
  [320, 844, 1],
  [640, 1688, 2],
] as const) {
  test(`task workspace density, reflow, focus, and contrast at ${width}px ${zoom}x`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height })
    const baselineState = data()
    baselineState.snapshot.policy.privateUsers = [42]
    baselineState.inventory.providers.forEach((provider) => {
      provider.configured = false
    })
    await fixture(page, baselineState)
    if (zoom === 2)
      await page.evaluate(() => {
        document.documentElement.style.zoom = "2"
      })
    const bar = page.locator("#save-status")
    await expect(bar).toHaveAttribute("data-compact", "true")
    await expect(bar.getByRole("button")).toHaveCount(0)

    const row = page
      .getByRole("row")
      .filter({ has: page.getByText("Fixture chat 1", { exact: true }) })
    const name = row.getByText("Fixture chat 1", { exact: true })
    const status = row.getByText("Saved: Enabled", { exact: true })
    const pause = row.getByRole("button", { name: "Pause ID 42", exact: true })
    await expect(pause).toBeVisible()
    const geometry = await row.evaluate((el) => ({
      rowHeight: el.getBoundingClientRect().height,
      firstRowBottom: el.getBoundingClientRect().bottom,
      fonts: Object.fromEntries(
        Object.entries({
          title: "#current-section-heading",
          body: ".radix-themes",
          input: "#access-id-input",
        }).map(([key, selector]) => {
          const element = document.querySelector(selector)
          if (!element) throw Error(selector)
          return [key, parseFloat(getComputedStyle(element).fontSize)]
        }),
      ),
      saveHeight: document.querySelector("#save-status")?.getBoundingClientRect().height,
    }))
    await testInfo.attach("geometry", {
      body: JSON.stringify(geometry),
      contentType: "application/json",
    })
    if (width === 1440) expect(geometry.firstRowBottom).toBeLessThanOrEqual(height)
    expect(geometry.rowHeight / zoom).toBeGreaterThanOrEqual(44)
    expect(geometry.fonts.title).toBeGreaterThanOrEqual(28)
    expect(geometry.fonts.title).toBeLessThanOrEqual(32)
    expect(geometry.fonts.body).toBe(16)
    expect(geometry.fonts.input).toBe(16)
    expect(
      await name.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
    ).toBeGreaterThanOrEqual(15)
    expect(
      await status.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
    ).toBeGreaterThanOrEqual(13)
    expect((geometry.saveHeight ?? Infinity) / zoom).toBeLessThan(93)
    await page.keyboard.press("Tab")
    await pause.focus()
    expect(await pause.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none")
    expect((await contrast(name)).text).toBeGreaterThanOrEqual(4.5)
    expect((await contrast(status)).text).toBeGreaterThanOrEqual(4.5)
    await pause.press("Enter")
    await row.getByRole("button", { name: "Undo changes for ID 42" }).press("Enter")
    await expect(pause).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(
      (
        await contrast(
          page.locator(".rt-TextFieldRoot").filter({ has: page.locator("#access-search") }),
        )
      ).border,
    ).toBeGreaterThanOrEqual(3)
  })
}

test("account menu returns keyboard focus without obscuring access IDs", async ({ page }) => {
  await fixture(page)
  const account = page.getByRole("button", { name: "Account", exact: true })
  await account.focus()
  await account.press("Enter")
  await expect(page.getByRole("menuitem", { name: "Sign out", exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(account).toBeFocused()
  await expect(
    page.getByRole("row").filter({ has: page.getByText("Fixture chat 1", { exact: true }) }),
  ).toContainText("42")
})
