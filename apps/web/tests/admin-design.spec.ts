import { expect, test } from "@playwright/test"
import { adminDesignFixture } from "./admin-design-fixture.js"
import { navigate, openProviderDetail } from "./admin-fixture.js"
import { contrast } from "./contrast.js"

const destinations = [
  ["Chats", "Chats"],
  ["Model Providers", "Providers & models"],
  ["Tool permissions", "Tool permissions"],
  ["Skills", "Skills"],
  ["MCP connections", "MCP servers"],
  ["Secrets & variables", "Secrets & variables"],
  ["GitHub mentions", "GitHub mentions"],
  ["Audit", "Audit log"],
  ["Durable", "Conversation logs"],
] as const

for (const [width, height, zoom] of [
  [320, 844, 1],
  [390, 844, 1],
  [768, 1024, 1],
  [1440, 1000, 1],
  [640, 1688, 2],
] as const) {
  test(`all settings and logs pages share the design without overflow at ${width}px ${zoom}x`, async ({
    page,
  }, info) => {
    test.setTimeout(90000)
    await page.setViewportSize({ width, height })
    const fixture = await adminDesignFixture(page)
    const menu = page.getByRole("button", { name: /^Sections ·/ })
    if (width <= 650) await menu.click()
    const currentLink = page.locator('.sidebar a[aria-current="page"]')
    await expect(currentLink).toHaveCSS("background-color", "rgb(37, 88, 63)")
    expect((await contrast(currentLink)).text).toBeGreaterThanOrEqual(4.5)
    if (width <= 650) await menu.click()
    if (zoom === 2)
      await page.evaluate(() => {
        document.documentElement.style.zoom = "2"
      })
    for (const [section, title] of destinations) {
      await navigate(page, section)
      if (section === "Durable")
        await page.getByRole("button", { name: "設計驗收測試群 · 42", exact: true }).click()
      await page.evaluate(() => window.scrollTo(0, 0))
      const heading = page.locator("#current-section-heading")
      await expect(heading).toHaveText(title)
      await expect(heading).toHaveCSS("font-size", width <= 360 ? "28px" : "30px")
      await expect(page.locator(".admin-shell > main")).toHaveCSS(
        "background-color",
        "rgb(255, 254, 250)",
      )
      const header = page.locator(".workspace-header")
      if (section === "Tool permissions") {
        await expect(header).toHaveCSS("background-color", "rgb(232, 247, 237)")
        await expect(heading).toHaveCSS("color", "rgb(32, 78, 59)")
      } else {
        await expect(header).toHaveCSS("background-color", "rgb(32, 78, 59)")
      }
      expect((await contrast(heading)).text).toBeGreaterThanOrEqual(4.5)
      const refresh = header.getByRole("button")
      if (await refresh.isVisible()) {
        const title = await heading.boundingBox()
        const action = await refresh.boundingBox()
        if (!title || !action) throw new Error("Missing header controls")
        expect(title.x + title.width).toBeLessThanOrEqual(action.x)
      }
      await expect(page.locator(".changes-bar")).toHaveCount(0)
      await expect(page.locator(".settings-saved-toast")).toHaveCount(0)
      if (section === "Durable") await expect(page.locator(".durable-inspector")).toBeVisible()
      else {
        const details = page.locator("#saved-settings-details")
        await expect(details).toBeVisible()
        expect(await details.getAttribute("open")).toBeNull()
      }
      if (section === "Secrets & variables")
        await expect(
          page.getByRole("heading", { name: "DEMO_SERVICE_TOKEN", exact: true }),
        ).toBeVisible()
      if (section === "GitHub mentions")
        await expect(
          page.getByRole("button", { name: "Reload local GitHub metadata", exact: true }),
        ).toBeEnabled()
      if (section === "Audit") await expect(page.locator(".activity-group").first()).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      for (const control of await page
        .locator("main :is(button, input, select, textarea):visible")
        .all()) {
        if (section === "Chats") await control.scrollIntoViewIfNeeded()
        const bounds = await control.boundingBox()
        if (!bounds) continue
        const label =
          (await control.getAttribute("aria-label")) ?? (await control.textContent()) ?? "control"
        expect(bounds.x, label).toBeGreaterThanOrEqual(-1)
        expect(bounds.x + bounds.width, label).toBeLessThanOrEqual(width + 1)
      }
      await page.screenshot({
        path: info.outputPath(`${section.toLowerCase().replaceAll(" ", "-")}.png`),
        fullPage: true,
      })
    }
    expect(fixture.methods.every((method) => method === "GET")).toBe(true)
  })
}

test("provider filters and independent add-provider search never write policy or credentials", async ({
  page,
}) => {
  const fixture = await adminDesignFixture(page)
  await navigate(page, "Model Providers")
  const cards = page.locator(".provider-card")
  await expect(cards).toHaveCount(2)
  const filters = page.getByRole("group", { name: "Provider status" })
  await filters.getByRole("button", { name: "Configured", exact: true }).click()
  await expect(cards).toHaveCount(1)
  await expect(cards).toContainText("Alpha")
  await filters.getByRole("button", { name: "Needs attention", exact: true }).click()
  await expect(cards).toHaveCount(1)
  await expect(cards).toContainText("Beta")
  await page.getByRole("textbox", { name: "Search providers" }).fill("nothing matches")
  await expect(cards).toHaveCount(0)
  await expect(
    page.getByText("No providers match. Adjust the search or status filter."),
  ).toBeVisible()
  await page.getByRole("button", { name: "Add provider", exact: true }).click()
  await expect(
    page.getByRole("button", { name: "Set up provider fixture", exact: true }),
  ).toBeVisible()
  await page.getByRole("button", { name: "Back to providers", exact: true }).click()
  await page.getByRole("textbox", { name: "Search providers" }).fill("")
  await filters.getByRole("button", { name: "All", exact: true }).click()
  await expect(cards).toHaveCount(2)
  expect(fixture.methods.every((method) => method === "GET")).toBe(true)
})

for (const width of [390, 1440]) {
  test(`expanded editors and review dialog stay in the shared style at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 1000 })
    const fixture = await adminDesignFixture(page)
    await navigate(page, "Model Providers")
    await openProviderDetail(page)
    await page.screenshot({ path: info.outputPath("provider-detail.png"), fullPage: true })
    await navigate(page, "MCP connections")
    await page.getByRole("button", { name: "Add connection", exact: true }).click()
    await page.screenshot({ path: info.outputPath("mcp-editor.png"), fullPage: true })
    await navigate(page, "Secrets & variables")
    await expect(
      page.getByRole("heading", { name: "DEMO_SERVICE_TOKEN", exact: true }),
    ).toBeVisible()
    await page.getByRole("tab", { name: "Variables", exact: true }).click()
    await expect(page.getByText("台灣", { exact: true })).toBeVisible()
    await page.screenshot({ path: info.outputPath("variables.png"), fullPage: true })
    await navigate(page, "Tool permissions")
    await page.getByRole("checkbox", { name: "Allow tool read", exact: true }).uncheck()
    await expect(page.locator(".changes-bar")).toBeVisible()
    await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
    await expect(page.getByRole("alertdialog")).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath("review-dialog.png"), fullPage: true })
    expect(fixture.methods.every((method) => method === "GET")).toBe(true)
    expect(fixture.policy.tools).toContain("read")
  })
}

for (const width of [320, 1440]) {
  test(`sign-in places the garden ${width === 320 ? "above" : "beside"} the controls at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 900 })
    await page.route("**/api/**", (route) =>
      route.fulfill({ status: 401, json: { error: "Administrator access required" } }),
    )
    await page.goto("/")
    const signIn = page.getByRole("button", { name: "Sign in with passkey", exact: true })
    await expect(signIn).toBeInViewport()
    const garden = page.locator(".session-garden")
    await expect(garden).toHaveAttribute("alt", "")
    await garden.evaluate((image: HTMLImageElement) => image.decode())
    const art = await garden.boundingBox()
    const button = await signIn.boundingBox()
    if (!art || !button) throw new Error("Missing sign-in layout")
    if (width === 320) {
      expect(art.width).toBe(width)
      expect(art.y + art.height).toBeLessThan(button.y)
    } else {
      expect(art.x + art.width).toBeLessThan(button.x)
      expect(art.height).toBe(900)
    }
    await page.keyboard.press("Tab")
    await expect(page.getByRole("combobox", { name: "Language" })).toBeFocused()
    await page.keyboard.press("Tab")
    await expect(signIn).toBeFocused()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath("sign-in.png"), fullPage: true })
  })
}
