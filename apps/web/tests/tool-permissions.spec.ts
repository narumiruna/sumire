import { initialPolicy, policySchema, validateReferences } from "@narumitw/sumire-policy"
import { expect, type Page, test } from "@playwright/test"
import type { Inventory } from "../src/api.js"
import {
  closeConnectionEditor,
  navigate,
  openConnectionEditor,
  openDisclosure,
} from "./admin-fixture.js"

async function setup(
  page: Page,
  options: {
    actor?: string
    inventory?: Inventory
    grants?: { tools: string[]; servers: string[] }
  } = {},
) {
  const initial = initialPolicy()
  initial.tools = options.grants?.tools ?? ["read", "bash", "mcp__fixture__read"]
  initial.servers = options.grants?.servers ?? ["fixture"]
  initial.privateUsers = [42, 43]
  initial.pausedChatIds = [43]
  let saved = structuredClone(initial)
  let revision = 1
  const inventory: Inventory = options.inventory ?? {
    builtInTools: ["read", "bash", "write"],
    tools: ["read", "bash", "write"],
    providers: [],
    mcp: [
      {
        name: "fixture",
        connection: "not tested",
        tools: ["mcp__fixture__read"],
        enabled: true,
        env: {},
        headers: {},
      },
    ],
  }
  const drive = inventory.mcp.find((server) => server.name === "drive")
  const published = drive?.tools
  const writes: string[] = []
  await page.route("**/api/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() !== "GET" || path.startsWith("/api/mcp/")) writes.push(path)
    if (path === "/api/session")
      return route.fulfill({ json: { actor: options.actor ?? "42", csrf: "fixture" } })
    if (path === "/api/settings") {
      if (request.method() === "PUT") {
        const next = policySchema.parse(request.postDataJSON().policy)
        try {
          validateReferences(next)
        } catch (error) {
          return route.fulfill({ status: 400, json: { error: String(error) } })
        }
        saved = next
        revision++
        for (const server of inventory.mcp) {
          if (!server.observation) continue
          server.observation = { state: "untested" }
          server.tools = []
        }
      }
      return route.fulfill({
        json: { policy: saved, revision, applied: revision, status: "applied" },
      })
    }
    if (path === "/api/inventory") return route.fulfill({ json: inventory })
    if (path === "/api/chats")
      return route.fulfill({
        json: [
          { id: 42, name: "Active chat", type: "private" },
          { id: 43, name: "Paused chat", type: "private" },
        ],
      })
    if (path === "/api/mcp/drive/discover" && drive && published) {
      drive.observation = { state: "succeeded", revision, completedAt: 2000 }
      drive.tools = published
      return route.fulfill({ json: {} })
    }
    if (path === "/api/mcp/fixture/discover") {
      inventory.mcp[0]?.tools.push("mcp__fixture__new")
      return route.fulfill({ json: {} })
    }
    if (path === "/api/mcp/draft") {
      revision++
      return route.fulfill({ json: {} })
    }
    return route.fulfill({ json: [] })
  })
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "Chats", exact: true })).toBeVisible()
  return { initial, writes, saved: () => saved }
}

const discovered = { state: "succeeded", revision: 1, completedAt: 1000 } as const

async function setupDirectory(page: Page) {
  const builtInTools = [
    "read",
    "write",
    "edit",
    "bash",
    "just-bash",
    "codemode",
    "read_chat_attachment",
    "read_url_content",
    "generate_image",
    "update_progress",
  ]
  const polymarket = ["polymarket_search", "polymarket_prices"]
  const three = ["threejs_build_project"]
  const mcp = [
    "docs",
    "github",
    "calendar",
    "drive",
    "notion",
    "linear",
    "sentry",
    "maps",
    "mail",
  ].map((name) => ({
    name,
    connection: "connected",
    observation: discovered,
    tools: ["search", "list_files", "read"].map((action) => `mcp__${name}__${action}`),
    env: {},
    headers: {},
  }))
  const tools = [...builtInTools, ...polymarket, ...three]
  const state = await setup(page, {
    inventory: {
      tools,
      builtInTools: tools,
      builtInToolGroups: { polymarket, "three-scenes": three },
      mcp,
      providers: [],
    },
    grants: {
      tools: [
        "read",
        "just-bash",
        "mcp__docs__search",
        "mcp__drive__search",
        "mcp__drive__list_files",
      ],
      servers: ["github"],
    },
  })
  await navigate(page, "Tool permissions")
  return state
}

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true })
}

function grant(page: Page, name: string) {
  return page.getByRole("checkbox", { name: `Allow tool ${name}`, exact: true })
}

test("source directory fits all tools and gives the list its space back", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const state = await setupDirectory(page)
  const toggle = page.locator(".source-toggle")
  const nav = page.getByRole("navigation", { name: "Sources" })
  const directory = page.locator(".source-options")
  const directoryId = await nav.getAttribute("id")
  const list = page.locator(".permission-results")
  const builtIn = button(page, "Built-in tools · 10 tools")
  await expect(nav.getByRole("button")).toHaveCount(13)
  await expect(button(page, "MCP: drive")).toContainText("3")
  await expect(page.locator(".permission-totals")).toHaveText("40 tool names · 12 source groups")
  await expect(button(page, "MCP: mail")).toBeInViewport({ ratio: 1 })
  expect(await directory.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
  const center = (element: Element) => {
    const box = element.getBoundingClientRect()
    return box.top + box.height / 2
  }
  expect(
    Math.abs((await builtIn.evaluate(center)) - (await nav.locator("strong").evaluate(center))),
  ).toBeLessThanOrEqual(2)
  const row = page.locator('.permission-row[data-permission-name="read"]')
  await expect(row).toHaveCSS("height", "56px")
  await expect(grant(page, "read_url_content")).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath("directory.png") })
  const listWidth = await list.evaluate((el) => el.clientWidth)
  for (const restricted of [false, true]) {
    if (restricted) await button(page, "MCP: drive").click()
    for (const key of ["Space", "Enter"]) {
      for (const open of [true, false]) {
        const name = open ? "Collapse sources" : "Expand sources"
        await expect(toggle).toHaveAccessibleName(name)
        await expect(toggle).toHaveAttribute("title", name)
        await expect(toggle).toHaveAttribute("aria-controls", directoryId ?? "")
        await expect(toggle).toHaveAttribute("aria-expanded", String(open))
        await expect(toggle).toHaveAccessibleDescription(
          restricted ? "Selected: 1 source" : "All sources",
        )
        await expect(toggle).toHaveText("")
        await expect(toggle).toHaveCSS("height", "38px")
        await expect(toggle).toHaveCSS("width", "38px")
        expect(
          await toggle.evaluate((el) => getComputedStyle(el, "::after").content !== "none"),
        ).toBe(restricted && !open)
        await toggle.press(key)
        await expect(toggle).toBeFocused()
        if (open) {
          await expect(nav).toBeHidden()
          expect(await list.evaluate((el) => el.clientWidth)).toBeGreaterThan(listWidth + 150)
        } else await expect(nav).toBeVisible()
      }
    }
  }
  expect(state.writes).toEqual([])
})

for (const width of [820, 390, 320]) {
  test(`source directory restores scroll and focus at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 820 ? 900 : 844 })
    const state = await setupDirectory(page)
    const toggle = page.locator(".source-toggle")
    await expect(toggle).toHaveAccessibleName("Expand sources")
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path: info.outputPath("directory.png") })
    await button(page, "Expand all").click()
    await grant(page, "write").check()
    await expect(page.locator(".changes-bar")).toBeVisible()
    await expect(button(page, "Review and save changes")).toBeInViewport({ ratio: 1 })
    const launcher = await page.locator(".feedback-launcher").boundingBox()
    const notice = await page.locator(".policy-save-scopes").boundingBox()
    if (!launcher || !notice) throw new Error("Missing feedback launcher or policy notice")
    expect(launcher.x + launcher.width).toBeLessThanOrEqual(notice.x)
    const target = grant(page, "mcp__drive__list_files")
    await target.evaluate((el) => el.scrollIntoView({ block: "center" }))
    await target.focus()
    await expect(target).toBeFocused()
    const position = () => page.evaluate(() => scrollY)
    const y = await position()
    expect(y).toBeGreaterThan(500)
    await expect(page.getByRole("textbox", { name: "Search tools and servers" })).toBeInViewport({
      ratio: 1,
    })
    await expect(page.getByRole("combobox", { name: "Tool status" })).toBeInViewport({ ratio: 1 })
    const drive = button(page, "MCP: drive")
    const show = button(page, "Show results")
    for (const close of [toggle, show]) {
      await toggle.click()
      await expect(show).toBeInViewport({ ratio: 1 })
      await page.screenshot({ path: info.outputPath("picker.png") })
      if (close === show) {
        await drive.click()
        await drive.click()
      }
      await close.click()
      await expect(toggle).toBeFocused()
      await expect.poll(position).toBe(y)
      await expect(target).toBeInViewport({ ratio: 1 })
    }
    await toggle.click()
    await drive.click()
    await show.click()
    await expect(toggle).toBeFocused()
    await expect(toggle).toHaveAccessibleDescription("MCP: drive")
    const gate = page.getByRole("checkbox", { name: "Allow server drive" })
    await expect(gate).toBeInViewport({ ratio: 1 })
    await gate.focus()
    expect(
      await gate.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      }),
    ).toBe(true)
    await page.screenshot({ path: info.outputPath("drive.png") })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.getByRole("textbox", { name: "Search tools and servers" }).fill("mcp__docs__search")
    await toggle.click()
    await button(page, "MCP: github").click()
    await toggle.click()
    await expect(toggle).toBeFocused()
    await expect(toggle).toHaveAccessibleDescription("Selected: 2 sources")
    await expect(page.getByText("No matching tools or servers.")).toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(state.writes).toEqual([])
  })
}

test("the changes bar does not cover the permission that opened it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const state = await setupDirectory(page)
  const last = grant(page, "update_progress")
  await last.focus()
  await expect(last).toBeInViewport({ ratio: 1 })
  await page.keyboard.press("Space")
  await expect(last).toBeFocused()
  await expect(page.locator(".changes-bar")).toBeVisible()
  await expect
    .poll(() =>
      last.evaluate((el) => {
        const bar = document.querySelector(".changes-bar")
        return bar && el.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top
      }),
    )
    .toBe(true)
  expect(state.writes).toEqual([])
})

test("closing the source picker keeps explicit group expansion changes", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const state = await setupDirectory(page)
  const toggle = page.locator(".source-toggle")
  const show = button(page, "Show results")
  const heading = button(page, "MCP: drive · 3 tools")
  await toggle.click()
  await button(page, "MCP: drive").click()
  await show.click()
  await expect(heading).toHaveAttribute("aria-expanded", "true")
  await toggle.click()
  await button(page, "Collapse all").click()
  await show.click()
  await expect(heading).toHaveAttribute("aria-expanded", "false")
  await toggle.click()
  await button(page, "Expand all").click()
  await toggle.click()
  await expect(heading).toHaveAttribute("aria-expanded", "true")
  expect(state.writes).toEqual([])
})

test("reverting a source selection restores collapsed groups above the scroll position", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const state = await setupDirectory(page)
  const toggle = page.locator(".source-toggle")
  const show = button(page, "Show results")
  const builtIn = button(page, "Built-in tools")
  const heading = button(page, "Built-in tools · 10 tools")
  await toggle.click()
  await builtIn.click()
  await button(page, "MCP: docs").click()
  await button(page, "MCP: drive").click()
  await button(page, "MCP: mail").click()
  await show.click()
  await heading.click()
  await expect(heading).toHaveAttribute("aria-expanded", "false")
  const target = grant(page, "mcp__drive__list_files")
  await target.evaluate((el) => el.scrollIntoView({ block: "center" }))
  const top = () => target.evaluate((el) => el.getBoundingClientRect().top)
  const before = await top()
  await toggle.click()
  await builtIn.click()
  await builtIn.click()
  await show.click()
  await expect(toggle).toBeFocused()
  await expect(heading).toHaveAttribute("aria-expanded", "false")
  await expect.poll(top).toBe(before)
  expect(state.writes).toEqual([])
})

test("source selections intersect search and status without replacing expansion or drafts", async ({
  page,
}) => {
  const state = await setupDirectory(page)
  const docs = button(page, "MCP: docs")
  const github = button(page, "MCP: github")
  const search = page.getByRole("textbox", { name: "Search tools and servers" })
  const status = page.getByRole("combobox", { name: "Tool status" })
  const rows = page.locator(".permission-row:visible")
  await grant(page, "write").check()
  await button(page, "Collapse all").click()
  await docs.click()
  await github.click()
  await expect(rows).toHaveCount(8)
  await expect(page.getByRole("button", { name: "Allow group", exact: true })).toHaveCount(2)
  await search.fill("search")
  await expect(rows).toHaveCount(2)
  await expect(grant(page, "mcp__drive__search")).toBeHidden()
  await expect(page.getByRole("button", { name: "Allow group" })).toHaveCount(0)
  await search.fill("no results")
  await expect(rows).toHaveCount(0)
  await expect(github).toHaveAttribute("aria-pressed", "true")
  await button(page, "Clear tool filters").click()
  await expect(rows).toHaveCount(8)
  await search.fill("search")
  await search.clear()
  await expect(rows).toHaveCount(8)
  await status.click()
  await page.getByRole("option", { name: "Blocked by policy" }).click()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText("mcp__docs__search")
  await expect(page.getByRole("button", { name: "Clear group" })).toHaveCount(0)
  await button(page, "Review server gate docs").click()
  await expect(page.getByRole("checkbox", { name: "Allow server docs" })).toBeFocused()
  await expect(docs).toHaveAttribute("aria-pressed", "true")
  await expect(github).toHaveAttribute("aria-pressed", "true")
  await github.click()
  await docs.click()
  await expect(button(page, "All sources")).toHaveAttribute("aria-pressed", "true")
  await expect(rows).toHaveCount(0)
  await docs.click()
  await button(page, "All sources").click()
  await expect(button(page, "MCP: docs · 3 tools")).toHaveAttribute("aria-expanded", "false")
  await button(page, "Built-in tools · 10 tools").click()
  await expect(grant(page, "write")).toBeChecked()
  await expect(page.locator(".changes-bar")).toContainText("1 unsaved change")
  expect(state.writes).toEqual([])
})

test("long exact names wrap in the picker, tool list and gate review", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  const name = "long_source_".repeat(5)
  const tool = "x".repeat(256)
  const state = await setup(page, {
    inventory: {
      tools: [],
      providers: [],
      mcp: [
        {
          name,
          tools: [tool],
          observation: discovered,
          connection: "connected",
          env: {},
          headers: {},
        },
      ],
    },
    grants: { tools: [tool], servers: [] },
  })
  await navigate(page, "Tool permissions")
  await button(page, "Expand sources").click()
  const source = button(page, `MCP: ${name}`)
  expect(await source.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await source.click()
  await button(page, "Show results").click()
  await expect(grant(page, tool)).toBeChecked()
  await page.getByRole("checkbox", { name: `Allow server ${name}` }).check()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await button(page, "Review and save changes").click()
  const dialog = page.getByRole("alertdialog")
  await expect(dialog.locator("code")).toHaveText(tool)
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  expect(state.writes).toEqual([])
})

test("exact shell names use independent ordinary tool rows", async ({ page }) => {
  const state = await setupDirectory(page)
  const bash = grant(page, "bash")
  const offline = grant(page, "just-bash")
  for (const [a, b] of [
    [false, true],
    [true, true],
    [true, false],
    [false, false],
  ] as const) {
    await bash.setChecked(a)
    await offline.setChecked(b)
    await expect(bash).toBeChecked({ checked: a })
    await expect(offline).toBeChecked({ checked: b })
    await expect(page.getByRole("alertdialog")).toHaveCount(0)
  }
  await savePolicy(page)
  await expect
    .poll(state.saved)
    .toEqual({ ...state.initial, tools: state.initial.tools.filter((n) => n !== "just-bash") })
  expect(state.writes).toEqual(["/api/settings"])
})

test("a legacy offline grant does not select a host shell or a renamed tool", async ({ page }) => {
  const tools = ["native_bash", "bash", "just_bash"]
  const state = await setup(page, {
    inventory: { tools, builtInTools: tools, providers: [], mcp: [] },
    grants: { tools: ["native_bash"], servers: [] },
  })
  await navigate(page, "Tool permissions")
  await expect(grant(page, "native_bash")).toBeChecked()
  await expect(page.locator('.permission-row[data-permission-name="native_bash"]')).toContainText(
    "Run offline commands",
  )
  await expect(grant(page, "bash")).not.toBeChecked()
  await expect(grant(page, "just_bash")).not.toBeChecked()
  await expect(grant(page, "just-bash")).toHaveCount(0)
  await grant(page, "just_bash").check()
  await savePolicy(page)
  await expect.poll(state.saved).toEqual({ ...state.initial, tools: ["native_bash", "just_bash"] })
})

test("MCP gate review includes hidden tools across pages, save and discard", async ({ page }) => {
  const state = await setupDirectory(page)
  const drive = button(page, "MCP: drive")
  await drive.click()
  const gate = page.getByRole("checkbox", { name: "Allow server drive" })
  await gate.check()
  await button(page, "MCP: github").click()
  await drive.click()
  await expect(gate).toBeHidden()
  await expect(page.locator(".changes-bar")).toContainText("1 unsaved change")
  const review = button(page, "Review and save changes")
  const dialog = page.getByRole("alertdialog")
  const impact = dialog
    .getByRole("region", { name: "MCP permission impact" })
    .getByRole("group", { name: "drive", exact: true })
  const names = ["mcp__drive__search", "mcp__drive__list_files"]
  await review.click()
  await expect(impact).toContainText("2 newly permitted tools")
  await expect(impact.locator("code")).toHaveText(names)
  await button(page, "Cancel").click()
  expect(state.writes).toEqual([])
  await navigate(page, "Skills")
  await review.click()
  await expect(impact.locator("code")).toHaveText(names)
  await button(page, "Save changes").click()
  await expect.poll(state.saved).toEqual({ ...state.initial, servers: ["github", "drive"] })
  await navigate(page, "Tool permissions")
  await drive.click()
  await gate.uncheck()
  await review.click()
  await expect(impact).toContainText("Tool inventory unavailable.")
  await expect(impact.locator("code")).toHaveCount(0)
  await button(page, "Cancel").click()
  await gate.check()
  await expect(page.locator(".changes-bar")).toBeHidden()
  expect(state.writes).toEqual(["/api/settings"])

  await navigate(page, "MCP connections")
  await button(page, "Test and discover drive").click()
  await navigate(page, "Tool permissions")
  await gate.uncheck()
  await review.click()
  await expect(impact).toContainText("2 tools no longer permitted")
  await expect(impact.locator("code")).toHaveText(names)
  await button(page, "Cancel").click()
  page.once("dialog", (dialog) => dialog.accept())
  await button(page, "Discard settings changes").click()
  await expect(gate).toBeChecked()
  await expect(page.locator(".changes-bar")).toBeHidden()
  expect(state.writes).toEqual(["/api/settings", "/api/mcp/drive/discover"])
})

test("localized source controls retain literal IDs, selection and MCP review", async ({ page }) => {
  const state = await setupDirectory(page)
  await button(page, "MCP: drive").click()
  await page.getByRole("checkbox", { name: "Allow server drive" }).check()
  for (const [locale, collapse, allow, review, title] of [
    [
      "ja",
      "ソースを折りたたむ",
      "ツール mcp__drive__search を許可",
      "変更を確認して保存",
      "MCP の権限変更による影響",
    ],
    ["zh-TW", "收合來源", "允許工具 mcp__drive__search", "審閱並儲存變更", "MCP 權限變更的影響"],
    [
      "en",
      "Collapse sources",
      "Allow tool mcp__drive__search",
      "Review and save changes",
      "MCP permission impact",
    ],
  ] as const) {
    await page.locator(".language-selector select").selectOption(locale)
    const summary = page.locator(".permission-trust summary")
    await expect(summary).toBeVisible()
    await expect(summary).toContainText("Telegram")
    await expect(summary).toContainText("/bash")
    await expect(summary).toContainText("Pi")
    await expect(button(page, collapse)).toHaveAttribute("title", collapse)
    await expect(button(page, "MCP: drive")).toHaveAttribute("aria-pressed", "true")
    await expect(page.getByRole("checkbox", { name: allow, exact: true })).toBeChecked()
    await button(page, review).click()
    await expect(page.getByRole("region", { name: title })).toContainText("mcp__drive__search")
    await page.keyboard.press("Escape")
    await expect(page.getByRole("alertdialog")).toBeHidden()
  }
  expect(state.writes).toEqual([])
})

async function savePolicy(page: Page) {
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  await page.getByRole("button", { name: "Save changes", exact: true }).click()
}

for (const width of [1440, 390]) {
  test(`one keyboard-accessible shared permission per name at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    const state = await setup(page)
    await navigate(page, "Tool permissions")
    await expect(
      page.getByRole("heading", { name: "Shared permissions", exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole("button", { name: /Edit global limits|Shared defaults|Selected chat/ }),
    ).toHaveCount(0)
    await expect(page.getByRole("checkbox", { name: /Default chat|Globally allow/ })).toHaveCount(0)
    await expect(
      page.getByText("New tools are denied until explicitly approved.", { exact: false }),
    ).toHaveCount(0)
    await openDisclosure(page, "Permission rules")
    await expect(
      page.getByText(/MCP discovery records published names without granting permissions/),
    ).toBeVisible()
    const summary = page.locator(".permission-summary")
    await expect(summary).toContainText("3 tools · 1 server")
    await expect(summary).not.toContainText("Draft permissions")
    const builtIn = page.getByRole("region", { name: "Built-in tools", exact: true })
    await expect(builtIn.getByRole("checkbox")).toHaveCount(3)
    const write = builtIn.getByRole("checkbox", { name: "Allow tool write", exact: true })
    await expect(write).toBeEnabled()
    await expect(write).not.toBeChecked()
    await expect(write).toHaveAccessibleDescription("Not selected")
    await write.focus()
    await page.keyboard.press("Space")
    await expect(write).toBeChecked()
    await expect(write).toHaveAccessibleDescription("Allowed")
    await expect(write).toBeFocused()
    await expect
      .poll(() =>
        write.evaluate((button) => {
          const rect = button.getBoundingClientRect()
          return button.contains(
            document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
          )
        }),
      )
      .toBe(true)
    await expect(summary).toContainText("Draft permissions")
    await expect(summary).toContainText("4 tools · 1 server")
    await expect(summary).toContainText("3 tools · 1 server")
    await page.screenshot({ path: testInfo.outputPath(`permissions-${width}.png`), fullPage: true })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await navigate(page, "Skills")
    await navigate(page, "Tool permissions")
    await expect(write).toBeChecked()
    expect(state.saved()).toEqual(state.initial)
    expect(state.writes).toEqual([])
    await savePolicy(page)
    await expect(page.getByText("Settings saved and applied.", { exact: true })).toBeVisible()
    expect(state.saved()).toEqual({ ...state.initial, tools: [...state.initial.tools, "write"] })
    expect(state.writes).toEqual(["/api/settings"])
  })
}

for (const width of [1440, 390]) {
  test(`imagegen capability diagnostics remain separate from shared permissions at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const inventory: Inventory = {
      tools: ["read", "bash", "generate_image"],
      builtInTools: ["read", "bash", "generate_image"],
      providers: [],
      mcp: [],
      toolAvailability: {
        generate_image: {
          available: false,
          reason: "Requires compatible openai-codex OAuth. Check Model providers.",
        },
      },
    }
    const state = await setup(page, { inventory })
    await navigate(page, "Tool permissions")
    if (
      (await page
        .getByRole("button", { name: "Built-in tools · 3 tools", exact: true })
        .getAttribute("aria-expanded")) === "false"
    )
      await page.getByRole("button", { name: "Built-in tools · 3 tools", exact: true }).click()
    const row = page
      .getByRole("listitem")
      .filter({ has: page.getByText("generate_image", { exact: true }) })
    await expect(row.getByText("Capability unavailable", { exact: true })).toBeVisible()
    await expect(row.getByText(/Requires compatible openai-codex OAuth/)).toBeVisible()
    const permission = row.getByRole("checkbox", { name: "Allow tool generate_image", exact: true })
    await expect(row.getByRole("checkbox")).toHaveCount(1)
    await expect(permission).not.toBeChecked()
    expect(state.writes).toEqual([])
    await permission.check()
    await expect(permission).toHaveAccessibleDescription("Allowed")
    await savePolicy(page)
    await expect(page.getByText("Settings saved and applied.", { exact: true })).toBeVisible()
    expect(state.saved()).toEqual({
      ...state.initial,
      tools: [...state.initial.tools, "generate_image"],
    })
    await expect(row.getByText("Capability unavailable", { exact: true })).toBeVisible()
    inventory.toolAvailability = {
      generate_image: {
        available: true,
        reason: "Codex OAuth is configured; experimental image access is not verified.",
      },
    }
    await page.reload()
    await expect(row.getByText("Capability configured", { exact: true })).toBeVisible()
    await expect(row.getByText(/experimental image access is not verified/)).toBeVisible()
    await expect(permission).toBeChecked()
    expect(state.writes).toEqual(["/api/settings"])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

for (const width of [1440, 390]) {
  test(`MCP tool groups collapse without changing permissions at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const state = await setup(page)
    await navigate(page, "Tool permissions")
    const summary = page.getByRole("button", { name: "MCP: fixture · 1 tool", exact: true })
    const tool = page.getByRole("checkbox", {
      name: "Allow tool mcp__fixture__read",
      exact: true,
    })
    await expect(summary).toBeVisible()
    await expect(tool).not.toBeVisible()
    await expect(page.getByRole("checkbox", { name: "Allow tool read", exact: true })).toBeVisible()
    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await summary.focus()
    await page.keyboard.press("Enter")
    await expect(tool).toBeVisible()
    await expect(tool).toBeChecked()
    await tool.uncheck()
    await summary.click()
    await expect(tool).not.toBeVisible()
    await summary.click()
    await expect(tool).not.toBeChecked()
    await expect(
      page.getByRole("checkbox", { name: "Allow server fixture", exact: true }),
    ).toBeChecked()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(state.writes).toEqual([])
    await savePolicy(page)
    await expect(page.getByText("Settings saved and applied.", { exact: true })).toBeVisible()
    expect(state.saved()).toEqual({ ...state.initial, tools: ["read", "bash"] })
  })
}

test("explains native shell access without granting file tools", async ({ page }) => {
  const tools = ["read", "write", "edit", "bash", "just_bash"]
  const state = await setup(page, {
    inventory: { tools, builtInTools: tools, providers: [], mcp: [] },
  })
  await navigate(page, "Tool permissions")
  const warning = page.getByLabel("Coding tool access", { exact: true })
  await expect(warning).toBeVisible()
  const summary = warning.locator("summary")
  await expect(summary).toBeVisible()
  await expect(summary).toContainText("bash can access host files")
  await expect(summary).toContainText("Telegram’s /bash enabled and unpaused")
  await expect(summary).toContainText("anyone in an active chat can run host commands directly")
  await expect(summary).toContainText("Disabling /bash does not revoke Pi’s bash access")
  await expect(summary).toContainText("offline just_bash")
  await expect(page.locator('.permission-row[data-permission-name="just_bash"]')).toContainText(
    "Run offline commands",
  )
  await summary.click()
  await expect(warning.getByText(/Even without file tool permissions/)).toBeVisible()
  await expect(warning).toContainText(
    "Even without file tool permissions, just_bash can read and write the workspace",
  )
  await expect(warning).toContainText("Unlike QEMU, native has no VM isolation")
  const allow = (name: string) =>
    page.getByRole("checkbox", { name: `Allow tool ${name}`, exact: true })
  await allow("read").uncheck()
  await allow("bash").uncheck()
  await expect(allow("just_bash")).not.toBeChecked()
  await allow("just_bash").check()
  for (const name of ["read", "write", "edit", "bash"]) {
    await expect(allow(name)).not.toBeChecked()
  }
  expect(state.saved()).toEqual(state.initial)
  expect(state.writes).toEqual([])
})

test("revoking a shared tool applies to all active chats and never resumes paused chats", async ({
  page,
}) => {
  const state = await setup(page)
  await navigate(page, "Tool permissions")
  const read = page.getByRole("checkbox", { name: "Allow tool read", exact: true })
  await read.uncheck()
  await expect(read).toHaveAccessibleDescription("Not selected")
  await expect(page.getByRole("region", { name: "Retained permission conflicts" })).toHaveCount(0)
  await navigate(page, "Chats")
  await expect(page.getByRole("button", { name: "Resume ID 43" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Pause ID 42" })).toBeVisible()
  await expect(page.getByRole("group", { name: "Authorized tools" })).toHaveCount(0)
  await navigate(page, "Tool permissions")
  await expect(read).not.toBeChecked()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  const review = page.getByRole("alertdialog")
  await expect(review).toContainText("Authorized tools: 0 added, 1 removed")
  await expect(review).toContainText("applies to all active chats")
  await expect(review).not.toContainText("shared defaults")
  expect(state.saved()).toEqual(state.initial)
  expect(state.writes).toEqual([])
  await review.getByRole("button", { name: "Save changes", exact: true }).click()
  await expect(page.getByText("Settings saved and applied.", { exact: true })).toBeVisible()
  expect(state.saved()).toEqual({ ...state.initial, tools: ["bash", "mcp__fixture__read"] })
  await page.reload()
  await expect(read).not.toBeChecked()
})

test("MCP connectivity, server gates, new tools, and manual approvals keep separate save boundaries", async ({
  page,
}) => {
  const state = await setup(page)
  await navigate(page, "MCP connections")
  await openConnectionEditor(page)
  await expect(
    page.getByRole("checkbox", { name: /Allow tool|Allow server|Default chat permission/ }),
  ).toHaveCount(0)
  await openDisclosure(page, "Connection permissions and discovery")
  await expect(
    page.getByText(/Connection configuration and enabled state do not grant execution permission/),
  ).toBeVisible()
  expect(state.writes).toEqual([])
  await closeConnectionEditor(page)
  await page.getByRole("button", { name: "Test and discover fixture", exact: true }).click()
  await page
    .getByRole("button", { name: "Manage tool and MCP server permissions", exact: true })
    .click()
  await page.getByRole("button", { name: "MCP: fixture · 2 tools", exact: true }).click()
  const discovered = page.getByRole("checkbox", {
    name: "Allow tool mcp__fixture__new",
    exact: true,
  })
  await expect(discovered).not.toBeChecked()
  expect(state.saved()).toEqual(state.initial)
  await discovered.check()
  const server = page.getByRole("checkbox", { name: "Allow server fixture", exact: true })
  await server.uncheck()
  const tool = page.getByRole("checkbox", { name: "Allow tool mcp__fixture__read", exact: true })
  await expect(tool).toBeChecked()
  await expect(discovered).toBeChecked()
  await expect(tool).toHaveAccessibleDescription(/Server gate blocked/)
  await expect(discovered).toHaveAccessibleDescription(/Server gate blocked/)
  await server.check()
  await expect(discovered).toHaveAccessibleDescription("Allowed")
  await openDisclosure(page, "Approve an exact tool name")
  await page
    .getByLabel("Additional approved tool name", { exact: true })
    .fill("mcp__offline__manual")
  await navigate(page, "MCP connections")
  await openConnectionEditor(page)
  await page.getByLabel("MCP server name", { exact: true }).fill("draft")
  await navigate(page, "Tool permissions")
  await expect(page.getByLabel("Additional approved tool name", { exact: true })).toHaveValue(
    "mcp__offline__manual",
  )
  await page.getByRole("button", { name: "Add tool to pending approval", exact: true }).click()
  await page.getByRole("button", { name: "Unknown source · 1 tool", exact: true }).click()
  await expect(
    page.getByRole("checkbox", { name: "Allow tool mcp__offline__manual", exact: true }),
  ).toBeChecked()
  await expect(page.getByText("Not in inventory", { exact: true })).toBeVisible()
  expect(state.saved()).toEqual(state.initial)
  await savePolicy(page)
  await expect(page.getByText("Unsubmitted editor draft", { exact: true })).toBeVisible()
  await openDisclosure(page, "Save and revision information")
  await expect(page.getByText("Saved revision applied.", { exact: true })).toBeVisible()
  await openDisclosure(page, "Revision details")
  await expect(page.locator("#application-status")).toContainText("Saved 2 · Applied 2 · applied")
  expect(state.saved()).toEqual({
    ...state.initial,
    tools: [...state.initial.tools, "mcp__fixture__new", "mcp__offline__manual"],
  })
  expect(state.writes).toEqual(["/api/mcp/fixture/discover", "/api/settings"])
  await navigate(page, "MCP connections")
  await openConnectionEditor(page)
  await expect(page.getByLabel("MCP server name", { exact: true })).toHaveValue("draft")
  await page.getByRole("button", { name: "Save connection", exact: true }).click()
  await expect(page.getByRole("button", { name: "Discard MCP draft", exact: true })).toHaveCount(0)
  expect(state.writes).toEqual(["/api/mcp/fixture/discover", "/api/settings", "/api/mcp/draft"])
})

test("bulk expansion persists per user and new groups start collapsed", async ({ page }) => {
  const state = await setup(page)
  await navigate(page, "Tool permissions")
  const builtin = page.getByRole("button", { name: "Built-in tools · 3 tools", exact: true })
  const fixture = page.getByRole("button", { name: "MCP: fixture · 1 tool", exact: true })
  await page.getByRole("button", { name: "Expand all", exact: true }).click()
  await expect(builtin).toHaveAttribute("aria-expanded", "true")
  await expect(fixture).toHaveAttribute("aria-expanded", "true")
  await page.reload()
  await expect(builtin).toHaveAttribute("aria-expanded", "true")
  await fixture.click()
  await page.reload()
  await expect(builtin).toHaveAttribute("aria-expanded", "true")
  await expect(fixture).toHaveAttribute("aria-expanded", "false")
  await page.getByRole("button", { name: "Collapse all", exact: true }).click()
  await page.reload()
  await expect(builtin).toHaveAttribute("aria-expanded", "false")
  await page.getByRole("button", { name: "Expand all", exact: true }).click()
  expect(state.writes).toEqual([])

  await setup(page, { actor: "43" })
  await navigate(page, "Tool permissions")
  await expect(builtin).toHaveAttribute("aria-expanded", "true")
  await expect(fixture).toHaveAttribute("aria-expanded", "false")

  await setup(page, {
    inventory: {
      tools: ["read", "bash", "write", "unattributed"],
      builtInTools: ["read", "bash", "write"],
      providers: [],
      mcp: [
        {
          name: "fixture",
          tools: ["mcp__fixture__read"],
          connection: "not tested",
          env: {},
          headers: {},
        },
        {
          name: "new-server",
          tools: ["plain-name"],
          connection: "not tested",
          env: {},
          headers: {},
        },
      ],
    },
  })
  await navigate(page, "Tool permissions")
  await expect(builtin).toHaveAttribute("aria-expanded", "true")
  await expect(fixture).toHaveAttribute("aria-expanded", "true")
  await expect(
    page.getByRole("button", { name: "MCP: new-server · 1 tool", exact: true }),
  ).toHaveAttribute("aria-expanded", "false")
  await expect(
    page.getByRole("button", { name: "Unknown source · 1 tool", exact: true }),
  ).toHaveAttribute("aria-expanded", "false")
})

test("groups each MCP gate with its tools and keeps zero-tool servers visible", async ({
  page,
}) => {
  const polymarket = ["polymarket_discovery_query", "polymarket_handle"]
  const scenes = ["threejs_open_canvas", "threejs_build_project", "threejs_unpublish_scene"]
  const builtInTools = ["read", "bash", ...polymarket, ...scenes]
  const fresh = {
    name: "fresh",
    tools: ["mcp__fresh__read"],
    connection: "not tested",
    enabled: true,
    env: {},
    headers: {},
  }
  const state = await setup(page, {
    inventory: {
      tools: builtInTools,
      builtInTools,
      builtInToolGroups: { polymarket, "three-scenes": scenes },
      providers: [],
      mcp: [fresh, { ...fresh, name: "paused", enabled: false, tools: [] }],
    },
  })
  await navigate(page, "Tool permissions")
  const polymarketGroup = page.getByRole("region", { name: "Polymarket", exact: true })
  const scenesGroup = page.getByRole("region", { name: "Three.js scenes", exact: true })
  const scenesToggle = scenesGroup.getByRole("button", { name: "Three.js scenes · 3 tools" })
  await expect(polymarketGroup.getByRole("button", { name: "Polymarket · 2 tools" })).toBeVisible()
  await expect(scenesToggle).toHaveAttribute("aria-expanded", "false")
  await scenesToggle.click()
  for (const name of scenes) {
    await expect(scenesGroup.getByRole("checkbox", { name: `Allow tool ${name}` })).toBeVisible()
  }
  const gates = page.getByRole("region", { name: "MCP server permissions", exact: true })
  const group = (name: string) => gates.getByRole("region", { name: `MCP: ${name}`, exact: true })
  const freshToggle = group("fresh").getByRole("button", { name: "MCP: fresh · 1 tool" })
  await expect(freshToggle).toHaveAttribute("aria-expanded", "false")
  await freshToggle.click()
  const freshRows = group("fresh").getByRole("listitem")
  await expect(freshRows).toHaveCount(2)
  await expect(freshRows.first()).toContainText("Server permission")
  await expect(freshRows.last()).toContainText("mcp__fresh__read")
  await expect(
    page
      .getByRole("region", { name: "Individual tool permissions" })
      .getByText("mcp__fresh__read", { exact: true }),
  ).toHaveCount(0)

  for (const [name, status] of [
    ["paused", "Connection disabled"],
    ["fixture", "Not in inventory"],
  ] as const) {
    await expect(group(name).getByText(status, { exact: true })).toBeVisible()
    await group(name)
      .getByRole("button", { name: `MCP: ${name} · 0 tools` })
      .click()
    await expect(group(name).getByRole("listitem")).toHaveCount(1)
    await expect(group(name).getByRole("checkbox", { name: `Allow server ${name}` })).toBeVisible()
  }
  const missing = gates.getByRole("checkbox", { name: "Allow server fixture" })
  await expect(missing).toBeChecked()
  await missing.uncheck()
  await expect(missing).not.toBeChecked()
  await missing.check()

  const search = page.getByRole("textbox", { name: "Search tools and servers" })
  await search.fill("Three.js")
  await expect(scenesGroup.getByRole("listitem")).toHaveCount(3)
  await expect(polymarketGroup).not.toBeVisible()
  await search.fill("MCP: fresh")
  await expect(freshRows).toHaveCount(2)
  await expect(group("fresh").getByRole("button", { name: "Allow group" })).toHaveCount(0)
  await expect(group("paused")).not.toBeVisible()
  await search.fill("mcp__fresh__read")
  await expect(freshRows).toHaveCount(1)
  await expect(freshRows.first()).toContainText("mcp__fresh__read")
  await search.clear()
  await expect(scenesToggle).toHaveAttribute("aria-expanded", "true")
  expect(state.writes).toEqual([])
})

test("reviews the exact built-in additions before staging them for the usual save review", async ({
  page,
}) => {
  const selected = ["read", "write", "edit"]
  const additions = ["bash", "just_bash", "codemode", "find", "grep"]
  const tools = [...selected, ...additions]
  const state = await setup(page, {
    inventory: { tools, builtInTools: tools, mcp: [], providers: [] },
    grants: { tools: selected, servers: [] },
  })
  await navigate(page, "Tool permissions")
  const allow = button(page, "Allow group")
  const preview = page.getByRole("group", { name: "New permissions: 5", exact: true })
  await allow.press("Enter")
  await expect(allow).toHaveAttribute("aria-expanded", "true")
  await expect(preview.getByRole("heading")).toBeFocused()
  await expect(preview.locator("code")).toHaveText(additions)
  await expect(grant(page, "bash")).not.toBeChecked()
  await expect(page.locator(".changes-bar")).toBeHidden()
  await preview.getByRole("button", { name: "Cancel" }).press("Enter")
  await expect(allow).toBeFocused()
  await expect(preview).toBeHidden()
  await expect(page.locator(".changes-bar")).toBeHidden()

  await allow.click()
  const search = page.getByRole("textbox", { name: "Search tools and servers" })
  await search.fill("bash")
  await expect(button(page, "Add to draft")).toHaveCount(0)
  await search.clear()
  await expect(preview).toBeHidden()
  await allow.click()
  await button(page, "Add to draft").press("Enter")
  await expect(button(page, "Built-in tools · 8 tools")).toBeFocused()
  await expect(preview).toBeHidden()
  for (const name of tools) await expect(grant(page, name)).toBeChecked()
  await button(page, "Review and save changes").click()
  await expect(page.getByRole("alertdialog")).toContainText("Authorized tools: 5 added, 0 removed")
  expect(state.saved()).toEqual(state.initial)
  expect(state.writes).toEqual([])
})

test("selects or clears an entire MCP group without changing unrelated permissions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 })
  const known = "mcp__fixture__read"
  const other = "mcp__fixture__new"
  const server = {
    name: "fixture",
    tools: [known, other],
    connection: "not tested",
    env: {},
    headers: {},
  }
  const state = await setup(page, {
    inventory: {
      tools: ["read", "bash", known, other],
      builtInTools: ["read", "bash"],
      providers: [],
      mcp: [server],
    },
  })
  await navigate(page, "Tool permissions")
  const group = page.getByRole("region", { name: "MCP: fixture", exact: true })
  await group.getByRole("button", { name: "MCP: fixture · 2 tools", exact: true }).click()
  const gate = group.getByRole("checkbox", { name: "Allow server fixture" })
  const tool = group.getByRole("checkbox", { name: `Allow tool ${known}` })
  const denied = group.getByRole("checkbox", { name: `Allow tool ${other}` })
  const allowGroup = group.getByRole("button", { name: "Allow group", exact: true })
  const removeGroup = group.getByRole("button", { name: "Clear group", exact: true })
  await expect(group.getByRole("checkbox")).toHaveCount(3)
  await expect(denied).not.toBeChecked()
  await expect(gate).toBeChecked()
  await expect(tool).toBeChecked()
  await allowGroup.click()
  const stage = group.getByRole("button", { name: "Add to draft", exact: true })
  await expect(group.getByRole("group", { name: "New permissions: 1" }).locator("code")).toHaveText(
    [other],
  )
  await expect(denied).not.toBeChecked()
  await expect(page.locator(".changes-bar")).toBeHidden()
  await stage.click()
  await expect(allowGroup).toBeDisabled()
  await expect(denied).toBeChecked()
  await expect(tool).toBeChecked()
  await expect(gate).toBeChecked()
  await removeGroup.click()
  await expect(removeGroup).toBeDisabled()
  await expect(gate).not.toBeChecked()
  await expect(tool).not.toBeChecked()
  await expect(denied).not.toBeChecked()
  await allowGroup.click()
  const preview = group.getByRole("group", { name: "New permissions: 3" })
  await expect(preview.locator("code")).toHaveText(["fixture", known, other])
  await expect(preview.getByText("MCP servers", { exact: true })).toBeVisible()
  await expect(preview.getByText("Tools", { exact: true })).toBeVisible()
  await expect(gate).not.toBeChecked()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await stage.click()
  await expect(gate).toBeChecked()
  await expect(tool).toBeChecked()
  await expect(denied).toBeChecked()
  await removeGroup.click()
  await expect(page.getByRole("checkbox", { name: "Allow tool read", exact: true })).toBeChecked()
  expect(state.writes).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await savePolicy(page)
  await expect(page.getByText("Settings saved and applied.", { exact: true })).toBeVisible()
  expect(state.saved()).toEqual({ ...state.initial, tools: ["read", "bash"], servers: [] })
})

test("duplicate tool names appear under both metadata servers and share existing name-based permissions", async ({
  page,
}) => {
  const inventory: Inventory = {
    tools: ["read", "bash", "write", "unattributed"],
    builtInTools: ["read", "bash", "write"],
    providers: [],
    mcp: [
      {
        name: "fixture",
        tools: ["mcp__fixture__read"],
        connection: "not tested",
        env: {},
        headers: {},
      },
      {
        name: "other",
        tools: ["mcp__fixture__read"],
        connection: "not tested",
        env: {},
        headers: {},
      },
    ],
  }
  await setup(page, { inventory })
  await navigate(page, "Tool permissions")
  await page.getByRole("button", { name: "Expand all", exact: true }).click()
  const first = page.getByRole("region", { name: "MCP: fixture", exact: true })
  const second = page.getByRole("region", { name: "MCP: other", exact: true })
  await expect(page.locator(".permission-totals")).toHaveText("5 tool names · 4 source groups")
  const permission = { name: "Allow tool mcp__fixture__read", exact: true }
  await expect(first.getByRole("checkbox", permission)).toHaveAccessibleDescription("Allowed")
  await expect(second.getByRole("checkbox", permission)).toHaveAccessibleDescription(
    /Server gate blocked.*other/,
  )
  await expect(first.getByRole("checkbox", permission)).toBeChecked()
  await expect(second.getByRole("checkbox", permission)).toBeChecked()
  await first.getByRole("checkbox", permission).uncheck()
  await expect(second.getByRole("checkbox", permission)).not.toBeChecked()
  await expect(page.getByRole("region", { name: "Permission editing scope" })).toContainText(
    "1 pending policy change",
  )
  await page.getByRole("button", { name: "Collapse all", exact: true }).click()
  await page.getByRole("button", { name: "Expand all", exact: true }).click()
  await expect(first.getByRole("checkbox", permission)).not.toBeChecked()
  await expect(second.getByRole("checkbox", permission)).not.toBeChecked()
  await expect(
    page
      .getByRole("region", { name: "Unknown source", exact: true })
      .getByText("unattributed", { exact: true }),
  ).toBeVisible()
})

test("unavailable or malformed local storage does not block expansion", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("sumire:tool-permissions:expanded:v1:42", "{invalid")
    Storage.prototype.setItem = () => {
      throw new Error("Storage disabled")
    }
  })
  const state = await setup(page)
  await navigate(page, "Tool permissions")
  const group = page.getByRole("button", { name: "MCP: fixture · 1 tool", exact: true })
  await expect(group).toHaveAttribute("aria-expanded", "false")
  await group.click()
  await expect(group).toHaveAttribute("aria-expanded", "true")
  await page.getByRole("button", { name: "Collapse all", exact: true }).click()
  await expect(group).toHaveAttribute("aria-expanded", "false")
  expect(state.writes).toEqual([])
})

test("legacy links open canonical permissions without policy changes or remote tests", async ({
  page,
}) => {
  const state = await setup(page)
  await page.goto("/?section=Tools+%2F+MCP&chat=42")
  await expect(page.getByRole("heading", { name: "Tool permissions", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Manage MCP servers", exact: true }).click()
  await expect(page.getByRole("heading", { name: "MCP servers", exact: true })).toBeVisible()
  await navigate(page, "Tool permissions")
  await page.goBack()
  await expect(page.getByRole("heading", { name: "MCP servers", exact: true })).toBeVisible()
  expect(state.writes).toEqual([])
})
