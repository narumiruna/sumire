import { generateKeyPairSync } from "node:crypto"
import type { Chat } from "@narumitw/sumire-contracts"
import type { Policy } from "@narumitw/sumire-policy"
import { expect, type Page, type Route, test } from "@playwright/test"
import {
  basePolicy,
  closeConnectionEditor,
  navigate as navigateSection,
  openConnectionEditor,
  openDisclosure,
  openProviderDetail,
  sectionLabel,
} from "./admin-fixture.js"

function chatResponse(route: Route, chats: Chat[]) {
  const url = new URL(route.request().url())
  const id = url.searchParams.get("id")
  if (id !== null) return route.fulfill({ json: chats.filter((chat) => String(chat.id) === id) })
  const query = (url.searchParams.get("q") ?? "").trim().toLowerCase()
  const offset = Number(url.searchParams.get("offset") ?? 0)
  return route.fulfill({
    json: chats
      .filter((chat) => chat.name.toLowerCase().includes(query) || String(chat.id) === query)
      .slice(offset, offset + 100),
  })
}

const policy: Policy = { ...basePolicy, groups: [] }
const inventory = {
  tools: ["read_url_content", "bash"],
  builtInTools: ["read_url_content", "bash"],
  providers: [
    {
      id: "fixture",
      name: "Fixture",
      configured: true,
      apiKey: true,
      oauth: true,
      models: [
        { id: "test", name: "Test", thinking: ["off", "low"], reasoning: true, image: true },
        {
          id: "other",
          name: "Other model",
          thinking: ["off"],
          reasoning: false,
          image: false,
        },
      ],
    },
  ],
  mcp: [],
}
async function navigate(page: Page, name: string, provider = "fixture") {
  await navigateSection(page, name)
  if (name === "Model Providers") {
    await openProviderDetail(page, provider)
    await expect(page.getByRole("heading", { name: "Connection", exact: true })).toBeVisible()
    if (await page.locator(".provider-authentication").count())
      await openDisclosure(page, "Authentication")
  }
  if (name === "MCP connections") await openConnectionEditor(page)
  if (name === "Audit") await openDisclosure(page, "Filters")
  if (name === "Tool permissions") {
    await openDisclosure(page, "Approve an exact tool name")
    await openDisclosure(page, "Permission rules")
    await page.getByRole("button", { name: "Expand all", exact: true }).click()
  }
}
async function openMcpJson(page: Page) {
  if (!(await page.getByLabel("Server configuration JSON").isVisible()))
    await page.getByText("Advanced server configuration JSON", { exact: true }).click()
}
function accessTable(page: Page) {
  return page.getByRole("table", { name: "Chat access", exact: true })
}

function accessRow(page: Page, id: number) {
  return accessTable(page)
    .getByRole("row")
    .filter({ has: page.getByText(String(id), { exact: true }) })
}

function botModel(page: Page) {
  return page.getByRole("combobox", { name: "Bot model", exact: true })
}

function thinkingLevel(page: Page) {
  return page.getByRole("combobox", { name: "Thinking level", exact: true })
}

async function confirmSettings(page: Page) {
  const saving = page.waitForRequest(
    (r) => r.url().endsWith("/api/settings") && r.method() === "PUT",
  )
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Save changes", exact: true })
    .click()
  return (await saving).postDataJSON()
}

async function setup(
  page: Page,
  {
    path = "/",
    signedIn = true,
    initial = {},
    chats = [{ id: 42, name: "Fixture chat", type: "private" }],
  }: {
    path?: string
    signedIn?: boolean
    initial?: Partial<Policy>
    chats?: Chat[]
  } = {},
) {
  let revision = 1
  let saved = { ...policy, ...initial }
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url())
    let data: unknown = {}
    if (url.pathname === "/api/session") {
      if (!signedIn) {
        await route.fulfill({ status: 401, json: { error: "Sign in" } })
        return
      }
      data = { csrf: "browser-fixture", actor: "42" }
    } else if (url.pathname === "/api/settings") {
      if (route.request().method() === "PUT") {
        expect(route.request().headers()["x-csrf-token"]).toBe("browser-fixture")
        saved = route.request().postDataJSON().policy
        revision++
      }
      data = { revision, applied: revision, status: "applied", policy: saved }
    } else if (url.pathname === "/api/inventory") data = inventory
    else if (url.pathname === "/api/chats") {
      await chatResponse(route, chats)
      return
    } else if (url.pathname === "/api/audit") data = []
    else if (url.pathname === "/api/providers/fixture/credential") {
      expect(route.request().postDataJSON().revision).toBe(revision)
      expect(route.request().headers()["x-csrf-token"]).toBe("browser-fixture")
      revision++
    }
    await route.fulfill({ json: data })
  })
  await page.goto(path)
}
for (const width of [1440, 390]) {
  test(`shows one responsive access table with full IDs and pending actions at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    await setup(page, {
      initial: { groups: [-1001234567890] },
      chats: [
        { id: 42, name: "Fixture chat", type: "private" },
        { id: -1001234567890, name: "", type: "supergroup" },
        { id: -200, name: "Unapproved channel", type: "channel" },
      ],
    })
    await expect(page.getByRole("region", { name: "Pending changes", exact: true })).toHaveCount(0)
    await expect(
      page.getByRole("button", { name: "Review and save changes", exact: true }),
    ).toHaveCount(0)
    const table = accessTable(page)
    await expect(table).toBeVisible()
    await expect(page.getByRole("table")).toHaveCount(1)
    await expect(table.locator('th[scope="col"]')).toHaveCount(4)
    await expect(table.getByRole("row")).toHaveCount(3)
    await expect(accessRow(page, 42)).toContainText("Fixture chat")
    await expect(accessRow(page, -1001234567890)).toContainText(/supergroup/i)
    await expect(table).not.toContainText("Unapproved channel")
    await expect(page.getByRole("tablist")).toHaveCount(0)
    await expect(page.getByRole("combobox", { name: /model|thinking/i })).toHaveCount(0)
    const input = await page.getByRole("textbox", { name: "Telegram ID to approve" }).boundingBox()
    const tableBox = await table.boundingBox()
    if (!input || !tableBox) throw new Error("Missing access form or table")
    expect(input.y + input.height).toBeLessThanOrEqual(tableBox.y)
    await page.screenshot({ path: testInfo.outputPath(`access-${width}.png`), fullPage: true })
    await accessRow(page, 42).getByRole("button", { name: "Revoke access for ID 42" }).click()
    await expect(
      accessRow(page, 42).getByRole("button", { name: "Undo changes for ID 42" }),
    ).toBeVisible()
    const bar = page.getByRole("region", { name: "Pending changes", exact: true })
    await expect(bar).toContainText("1 unsaved change")
    await bar.scrollIntoViewIfNeeded()
    expect(await bar.evaluate((el) => getComputedStyle(el).position)).toBe("fixed")
    const barBox = await bar.boundingBox()
    expect(barBox?.y).toBeGreaterThanOrEqual(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`pending-${width}.png`), fullPage: true })
  })
}

test("operates row controls by keyboard without submitting policy changes", async ({ page }) => {
  await setup(page, { initial: { groups: [-100], pausedChatIds: [-100] } })
  const writes: string[] = []
  page.on("request", (request) => {
    if (request.method() !== "GET") writes.push(request.url())
  })
  const pause = page.getByRole("button", { name: "Pause ID 42", exact: true })
  const resume = page.getByRole("button", { name: "Resume ID -100", exact: true })
  await pause.focus()
  await page.keyboard.press("Enter")
  await expect(
    page.getByRole("button", { name: "Undo changes for ID 42", exact: true }),
  ).toBeFocused()
  await resume.focus()
  await page.keyboard.press("Space")
  await expect(
    page.getByRole("button", { name: "Undo changes for ID -100", exact: true }),
  ).toBeFocused()
  await page.getByRole("button", { name: "Undo changes for ID 42" }).press("Enter")
  await expect(pause).toBeVisible()
  await expect(
    accessRow(page, -100).getByRole("button", { name: "Undo changes for ID -100" }),
  ).toBeVisible()
  await page.getByRole("button", { name: "Undo changes for ID -100" }).press("Space")
  await expect(resume).toBeVisible()
  await expect(page.getByRole("region", { name: "Pending changes", exact: true })).toHaveCount(0)
  expect(writes).toEqual([])
})

test("provider workflow separates local authentication from model saving", async ({ page }) => {
  await setup(page)
  await page.route("**/api/inventory", (route) =>
    route.fulfill({
      json: {
        ...inventory,
        providers: [{ ...inventory.providers[0], configured: false }],
      },
    }),
  )
  await page.reload()
  const writes: string[] = []
  page.on("request", (request) => {
    if (request.method() !== "GET") writes.push(request.url())
  })
  await navigate(page, "Model Providers")
  await expect(page.getByText("Missing credential", { exact: true })).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Configure authentication", exact: true }),
  ).toBeVisible()
  await openDisclosure(page, "Credential checks")
  await expect(page.getByText("Model availability is unverified.", { exact: false })).toBeVisible()
  await chooseModel(page)
  await expect(
    page.getByRole("button", { name: "Add to allowed models", exact: true }),
  ).toBeEnabled()
  await page.getByRole("button", { name: "Edit bot model", exact: true }).click()
  await expect(botModel(page)).toContainText("Test")
  await expect(page.locator("#save-status")).toContainText("Provider: Unsaved selection")
  await expect(page.getByRole("region", { name: "Pending changes", exact: true })).toContainText(
    "Unsubmitted editor draft",
  )
  expect(writes).toEqual([])
})

test("keeps provider setup on the shared model page and opens authentication without saving", async ({
  page,
}) => {
  await setup(page)
  await page.route("**/api/inventory", (route) =>
    route.fulfill({
      json: { ...inventory, providers: [{ ...inventory.providers[0], configured: false }] },
    }),
  )
  await page.reload()
  await navigateSection(page, "Model Providers")
  const setupRegion = page.getByRole("region", { name: "Bot model setup", exact: true })
  await expect(setupRegion).toContainText("Authentication required")
  await setupRegion.getByRole("button", { name: "Configure provider", exact: true }).click()
  await expect(
    page.getByRole("button", { name: "Configure authentication", exact: true }),
  ).toBeVisible()
  await expect(page.getByRole("region", { name: "Pending changes", exact: true })).toHaveCount(0)
})

test("removing the current model clears thinking and does not select another allowed model", async ({
  page,
}) => {
  await setup(page, {
    initial: { models: ["fixture/test", "fixture/other"], thinking: "low" },
  })
  await navigateSection(page, "Model Providers")
  const models = page.locator("#model-availability")
  await models.getByRole("checkbox", { name: "fixture/test", exact: true }).uncheck()
  await expect(models.getByRole("checkbox", { name: "fixture/other", exact: true })).toBeChecked()
  await expect(botModel(page)).not.toContainText(/Test|Other/)
  await expect(thinkingLevel(page)).toContainText("off")
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  await expect(page.getByRole("alertdialog")).toContainText("fixture/test")
  expect(await confirmSettings(page)).toEqual({
    revision: 1,
    policy: { ...policy, model: null, models: ["fixture/other"], thinking: "off" },
  })
})

test("one review saves bot and tool settings while preserving every access state", async ({
  page,
}) => {
  const initial: Policy = { ...policy, groups: [-100], pausedChatIds: [-100] }
  await setup(page, { initial })
  let writes = 0
  page.on("request", (request) => {
    if (request.method() !== "GET") writes++
  })
  await navigate(page, "Tool permissions")
  await page.getByRole("checkbox", { name: "Allow tool bash", exact: true }).check()
  await navigateSection(page, "Model Providers")
  await thinkingLevel(page).click()
  await page.getByRole("option", { name: "low", exact: true }).click()
  const review = page.getByRole("button", { name: "Review and save changes", exact: true })
  await review.click()
  const dialog = page.getByRole("alertdialog")
  await expect(dialog).toContainText("Thinking level")
  await expect(dialog).toContainText("Authorized tools: 1 added, 0 removed")
  await expect(dialog).not.toContainText(/override|inheritance/i)
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
  expect(writes).toBe(0)
  await review.click()
  expect(await confirmSettings(page)).toEqual({
    revision: 1,
    policy: { ...initial, tools: ["read_url_content", "bash"], thinking: "low" },
  })
  await expect(review).toHaveCount(0)
  expect(writes).toBe(1)
  await navigate(page, "Chats")
  await expect(page.getByRole("button", { name: "Resume ID -100", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Pause ID 42", exact: true })).toBeVisible()
})

async function chooseProvider(page: Page) {
  await page.getByRole("button", { name: "Back to providers", exact: true }).click()
  await page.getByRole("button", { name: "Add provider", exact: true }).click()
  const search = page.getByRole("textbox", { name: "Search providers", exact: true })
  await search.fill("fixt")
  await search.press("Tab")
  const setup = page.getByRole("button", { name: "Set up provider fixture", exact: true })
  await expect(setup).toBeFocused()
  await setup.press("Enter")
}
async function openCustomEndpoint(page: Page, existing = false) {
  if (!existing) {
    await page.getByRole("button", { name: "Back to providers", exact: true }).click()
    await page.getByRole("button", { name: "Add provider", exact: true }).click()
    await page.getByRole("button", { name: "Add custom endpoint", exact: true }).click()
  }
  await openDisclosure(page, "Custom endpoint")
  if (existing)
    await page.getByRole("button", { name: "Edit configuration custom", exact: true }).click()
}
async function chooseModel(page: Page, query = "Other") {
  await page.getByRole("button", { name: /^Model: / }).click()
  await page.getByRole("combobox", { name: "Search model" }).fill(query)
  await page.getByRole("combobox", { name: "Search model" }).press("Enter")
}
for (const existing of [false, true]) {
  test(`discards a ${existing ? "saved" : "new"} custom endpoint draft without changing policy`, async ({
    page,
  }) => {
    await setup(page)
    const custom = {
      id: "custom",
      enabled: true,
      baseUrl: "https://models.example.test/v1",
      api: "openai-completions",
      models: [
        {
          id: "test",
          name: "Test",
          reasoning: false,
          image: false,
          contextWindow: 8000,
          maxTokens: 1000,
        },
      ],
    }
    if (existing) {
      await page.route("**/api/settings", (route) =>
        route.fulfill({
          json: {
            revision: 1,
            applied: 1,
            status: "applied",
            policy: { ...policy, providers: [custom] },
          },
        }),
      )
      await page.reload()
    }
    const mutations: string[] = []
    page.on("request", (r) => {
      if (r.method() !== "GET") mutations.push(r.url())
    })
    await navigate(page, "Access")
    await page.getByRole("button", { name: "Revoke access for ID 42" }).click()
    await navigate(page, "Model Providers", existing ? "custom" : "fixture")
    await openCustomEndpoint(page, existing)
    await page.getByLabel("Provider ID", { exact: true }).fill("abandoned")
    await page.getByLabel("Model ID (required for custom endpoint)").fill("abandoned-model")
    await page.getByRole("button", { name: "Add / update model", exact: true }).click()
    await expect(
      page.getByRole("button", { name: "Review and save changes", exact: true }),
    ).toBeDisabled()
    await page.getByRole("button", { name: "Discard custom endpoint draft", exact: true }).click()
    await expect(page.getByLabel("Provider ID", { exact: true })).toHaveValue(
      existing ? "custom" : "",
    )
    await expect(page.getByLabel("API base URL")).toHaveValue(existing ? custom.baseUrl : "")
    await expect(
      page.getByRole("button", { name: "Edit model abandoned-model", exact: true }),
    ).toHaveCount(0)
    await expect(
      page.getByRole("button", { name: "Review and save changes", exact: true }),
    ).toBeEnabled()
    await expect(page.getByText(/\d+ unsaved changes?/).first()).toBeVisible()
    await navigate(page, "Access")
    await expect(page.getByRole("button", { name: "Revoke access for ID 42" })).toHaveCount(0)
    expect(mutations).toEqual([])
    page.once("dialog", (dialog) => dialog.accept())
    await page.getByRole("button", { name: "Discard settings changes", exact: true }).click()
    await expect(page.getByRole("button", { name: "Refresh settings", exact: true })).toBeEnabled()
    expect(
      await page.evaluate(() => {
        const event = new Event("beforeunload", { cancelable: true })
        window.dispatchEvent(event)
        return event.defaultPrevented
      }),
    ).toBe(false)
  })
}

for (const customDraft of [false, true]) {
  test(`keeps the MCP ${customDraft ? "custom draft" : "new-server template"} through an existing name prefix`, async ({
    page,
  }) => {
    await setup(page)
    await page.route("**/api/inventory", (route) =>
      route.fulfill({
        json: {
          ...inventory,
          mcp: [
            {
              name: "existing",
              enabled: true,
              exposure: "codemode",
              connection: "not tested",
              tools: [],
              env: {},
              headers: {},
            },
          ],
        },
      }),
    )
    await page.reload()
    await navigate(page, "MCP connections")
    await page.getByText("Advanced server configuration JSON", { exact: true }).click()
    const json = page.getByLabel("Server configuration JSON")
    if (customDraft) await json.fill('{"command":"draft-server","args":["--draft"]}')
    const draft = await json.inputValue()
    let mutations = 0
    page.on("request", (r) => {
      if (r.method() !== "GET") mutations++
    })
    const name = page.getByLabel("MCP server name")
    await name.pressSequentially("existing")
    await expect(json).toHaveValue(draft)
    await name.pressSequentially("-v2")
    await expect(name).toHaveValue("existing-v2")
    await expect(json).toHaveValue(draft)
    page.once("dialog", (dialog) => dialog.dismiss())
    await closeConnectionEditor(page)
    await closeConnectionEditor(page)
    await page.getByRole("button", { name: "Edit fields for existing", exact: true }).click()
    await expect(name).toHaveValue("existing-v2")
    await expect(json).toHaveValue(draft)
    page.once("dialog", (dialog) => dialog.accept())
    await closeConnectionEditor(page)
    await closeConnectionEditor(page)
    await page.getByRole("button", { name: "Edit fields for existing", exact: true }).click()
    await expect(name).toHaveValue("existing")
    await expect(json).toHaveValue("{}")
    expect(mutations).toBe(0)
  })
}

for (const transport of ["stdio", "http"]) {
  test(`starts an empty update after explicit selection of an existing ${transport} MCP server`, async ({
    page,
  }) => {
    await setup(page)
    await page.route("**/api/inventory", (route) =>
      route.fulfill({
        json: {
          ...inventory,
          mcp: [
            {
              name: "existing",
              enabled: true,
              exposure: "codemode",
              connection: "not tested",
              tools: [],
              env: transport === "stdio" ? { TOKEN_A: null, TOKEN_B: null } : {},
              headers: transport === "http" ? { TOKEN_A: null, TOKEN_B: null } : {},
            },
          ],
        },
      }),
    )
    await page.reload()
    await navigate(page, "MCP connections")
    await closeConnectionEditor(page)
    await closeConnectionEditor(page)
    await page.getByRole("button", { name: "Edit fields for existing", exact: true }).click()
    await expect(page.getByLabel("Server configuration JSON")).toHaveValue("{}")
    await page.getByText("Secret preservation and transport rules", { exact: true }).click()
    await expect(page.getByText("Omitted keys are removed.", { exact: false })).toBeVisible()
    await openMcpJson(page)
    const scope = transport === "stdio" ? "env" : "headers"
    await page
      .getByLabel("Server configuration JSON")
      .fill(JSON.stringify({ [scope]: { TOKEN_A: null } }))
    const saving = page.waitForRequest(
      (r) => r.url().endsWith("/api/mcp/existing") && r.method() === "PUT",
    )
    await page.getByRole("button", { name: "Save connection" }).click()
    expect((await saving).postDataJSON().config).toEqual({ [scope]: { TOKEN_A: null } })
  })
}

test("unauthorized visitor sees only passkey sign-in", async ({ page }) => {
  await setup(page, { signedIn: false })
  await expect(page.getByRole("button", { name: "Sign in with passkey" })).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Review and save changes", exact: true }),
  ).toHaveCount(0)
})

test("denied registration offers recovery, not another attempt with the stale setup link", async ({
  page,
}) => {
  await setup(page, { signedIn: false })
  let attempts = 0
  await page.route("**/auth/passkey/register/options", (route) => {
    attempts++
    return route.fulfill({ status: 403, json: { error: "Registration denied" } })
  })
  await page.goto("/#setup=" + "x".repeat(43))
  const register = page.getByRole("button", { name: "Register passkey" })
  await register.click()
  await expect(page.getByRole("alert")).toContainText("five minutes")
  await expect(page.getByText("/admin", { exact: true })).toBeVisible()
  await expect(register).toHaveCount(0)
  await page.evaluate(() => {
    window.location.hash = "setup=" + "y".repeat(43)
  })
  await expect(register).toBeVisible()
  await expect(page.getByRole("alert")).toHaveCount(0)
  expect(attempts).toBe(1)
})

test("registers and signs in with a browser passkey without Telegram Web Login", async ({
  page,
  context,
}) => {
  await setup(page, { signedIn: false })
  const localUrl = new URL(page.url())
  localUrl.hostname = "localhost"
  const origin = localUrl.origin
  const client = await context.newCDPSession(page)
  await client.send("WebAuthn.enable")
  await client.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  const challenge = Buffer.from("registration-challenge-fixture-32").toString("base64url")
  const user = Buffer.from("administrator-fixture").toString("base64url")
  let registrations = 0
  let authentications = 0
  await page.route("**/auth/passkey/**", async (route) => {
    const path = new URL(route.request().url()).pathname
    expect(route.request().method()).toBe("POST")
    expect(route.request().headers().origin).toBe(origin)
    if (path === "/auth/passkey/register/options") {
      expect(route.request().postDataJSON()).toEqual({ setup: "s".repeat(43) })
      await route.fulfill({
        json: {
          challenge,
          rp: { id: "localhost", name: "Sumire" },
          user: { id: user, name: "Administrator", displayName: "Administrator" },
          pubKeyCredParams: [{ type: "public-key", alg: -7 }],
          authenticatorSelection: { residentKey: "required", userVerification: "required" },
          attestation: "none",
        },
      })
    } else if (path === "/auth/passkey/authenticate/options")
      await route.fulfill({ json: { challenge, rpId: "localhost", userVerification: "required" } })
    else {
      const response = route.request().postDataJSON().response
      expect(response.type).toBe("public-key")
      expect(response.id).toBeTruthy()
      if (path === "/auth/passkey/register/verify") {
        registrations++
        expect(response.response.attestationObject).toBeTruthy()
      } else {
        authentications++
        expect(response.response.signature).toBeTruthy()
        expect(response.response.userHandle).toBe(user)
      }
      await route.fulfill({ json: { csrf: "browser-fixture", actor: "42" } })
    }
  })
  await page.goto(`${origin}/#setup=${"s".repeat(43)}`)
  await expect(page.getByRole("button", { name: "Register passkey" })).toBeVisible()
  await expect(page).toHaveURL(`${origin}/`)
  await page.getByRole("button", { name: "Register passkey" }).click()
  await expect(page.getByRole("button", { name: "Account", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Account", exact: true }).click()
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click()
  await page.getByRole("button", { name: "Sign in with passkey" }).click()
  await expect(page.getByRole("button", { name: "Account", exact: true })).toBeVisible()
  expect(registrations).toBe(1)
  expect(authentications).toBe(1)
})

test("confirms MCP deletion, sends the saved revision, and refreshes inventory", async ({
  page,
}) => {
  await setup(page)
  let deleted = false
  let attempts = 0
  await page.route("**/api/inventory", (route) =>
    route.fulfill({
      json: {
        ...inventory,
        mcp: deleted
          ? []
          : [
              {
                name: "obsolete",
                enabled: false,
                connection: "not tested",
                tools: [],
                env: { TOKEN: null },
                headers: {},
              },
            ],
      },
    }),
  )
  await page.route("**/api/mcp/obsolete", async (route) => {
    attempts++
    expect(route.request().method()).toBe("DELETE")
    expect(route.request().headers()["x-csrf-token"]).toBe("browser-fixture")
    expect(route.request().postDataJSON()).toEqual({ revision: 1 })
    if (attempts === 1) {
      await route.fulfill({ status: 409, json: { error: "Settings changed; reload" } })
      return
    }
    deleted = true
    await route.fulfill({ json: { ok: true } })
  })
  await page.reload()
  await navigate(page, "MCP connections")
  await closeConnectionEditor(page)
  await page.getByRole("button", { name: "Actions for obsolete", exact: true }).click()
  await page.getByRole("menuitem", { name: "Delete obsolete", exact: true }).click()
  await expect(page.getByRole("alertdialog")).toContainText("inline credentials")
  await expect(page.getByRole("alertdialog")).toContainText(
    "Referenced values remain in Secrets & variables",
  )
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  expect(attempts).toBe(0)
  await closeConnectionEditor(page)
  await page.getByRole("button", { name: "Actions for obsolete", exact: true }).click()
  await page.getByRole("menuitem", { name: "Delete obsolete", exact: true }).click()
  await page.getByRole("button", { name: "Delete server and apply", exact: true }).click()
  await expect(page.getByRole("alert")).toContainText("Settings changed; reload")
  await expect(
    page.getByRole("button", { name: "Actions for obsolete", exact: true }),
  ).toBeVisible()
  await closeConnectionEditor(page)
  await page.getByRole("button", { name: "Actions for obsolete", exact: true }).click()
  await page.getByRole("menuitem", { name: "Delete obsolete", exact: true }).click()
  await page.getByRole("button", { name: "Delete server and apply", exact: true }).click()
  await expect(page.getByRole("button", { name: "Actions for obsolete", exact: true })).toHaveCount(
    0,
  )
  expect(attempts).toBe(2)
})

test("edits private access and saves with a confirmation", async ({ page }) => {
  await setup(page)
  await navigate(page, "Access")
  await page.getByLabel("Telegram ID to approve").fill("43")
  await page.getByRole("button", { name: "Review approval" }).click()
  await expect(page.getByRole("alertdialog")).toContainText("Private-message access: approve 43")
  expect(await confirmSettings(page)).toEqual({
    revision: 1,
    policy: { ...policy, privateUsers: [42, 43] },
  })
  await expect(accessRow(page, 43).getByRole("button", { name: "Pause ID 43" })).toBeVisible()
  await expect(page.getByText("Settings saved and applied.", { exact: true })).toBeVisible()
})

test("stages a catalog model, then selects it for the bot in a single policy transaction", async ({
  page,
}) => {
  await setup(page, { initial: { thinking: "low" } })
  const writes: string[] = []
  page.on("request", (request) => {
    if (request.method() !== "GET") writes.push(new URL(request.url()).pathname)
  })
  await navigateSection(page, "Model Providers")
  await botModel(page).click()
  await expect(page.getByRole("option", { name: "Test", exact: true })).toBeVisible()
  await expect(page.getByRole("option", { name: "Other model", exact: true })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await openProviderDetail(page)
  await chooseModel(page)
  await page.getByRole("button", { name: "Add to allowed models", exact: true }).click()
  await expect(page.getByRole("alertdialog")).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Model: / })).toHaveText(/Other model/)
  await page.getByRole("button", { name: "Edit bot model", exact: true }).click()
  await expect(botModel(page)).toContainText("Test")
  await expect(thinkingLevel(page)).toContainText("low")
  await expect(page.getByRole("checkbox", { name: "fixture/other", exact: true })).toBeChecked()
  await botModel(page).click()
  await page.getByRole("option", { name: "Other model", exact: true }).click()
  await expect(thinkingLevel(page)).toContainText("off")
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  const review = page.getByRole("alertdialog")
  await expect(review).toContainText("Model: fixture/test → fixture/other")
  await expect(review).toContainText("Add allowed model: fixture/other")
  expect(writes).toEqual([])
  expect(await confirmSettings(page)).toEqual({
    revision: 1,
    policy: { ...policy, model: "fixture/other", models: ["fixture/test", "fixture/other"] },
  })
  await expect(page.getByRole("button", { name: "Review and save changes" })).toHaveCount(0)
  expect(writes).toEqual(["/api/settings"])
})

test("loads the saved provider, bot model, thinking level, and allowed models", async ({
  page,
}) => {
  await setup(page, { initial: { thinking: "low" } })
  let mutations = 0
  page.on("request", (r) => {
    if (r.method() === "PUT") mutations++
  })
  await navigateSection(page, "Model Providers")
  await expect(botModel(page)).toContainText("Test")
  await expect(thinkingLevel(page)).toContainText("low")
  await expect(page.getByRole("checkbox", { name: "fixture/test", exact: true })).toBeChecked()
  await openProviderDetail(page)
  await expect(page.getByRole("heading", { name: "Fixture", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Model: / })).toHaveText(/Test/)
  await expect(page.getByRole("combobox", { name: "Thinking level" })).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Models", exact: true })).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Add to allowed models", exact: true }),
  ).toBeDisabled()
  await expect(page.getByRole("region", { name: "Usage policy references" })).toContainText(
    "Bot model: fixture/test. Allowed models from this provider: 1.",
  )
  await expect(page.getByRole("list", { name: "Explicit chat policy references" })).toHaveCount(0)
  await page.getByRole("button", { name: "Edit bot model", exact: true }).click()
  await expect(thinkingLevel(page)).toContainText("low")
  expect(mutations).toBe(0)
})

test("updates untouched provider fields when saved settings are reloaded", async ({ page }) => {
  await setup(page)
  let current = structuredClone(policy)
  await page.route("**/api/settings", (route) =>
    route.fulfill({ json: { revision: 2, applied: 2, status: "applied", policy: current } }),
  )
  await page.reload()
  await navigate(page, "Model Providers")
  await expect(page.getByRole("button", { name: /^Model: / })).toHaveText(/Test/)
  current = {
    ...policy,
    models: ["fixture/test", "fixture/other"],
    model: "fixture/other",
  }
  await page.getByRole("button", { name: "Refresh settings", exact: true }).click()
  await expect(page.getByRole("button", { name: /^Model: / })).toHaveText(/Other model/)
  await expect(page.getByRole("heading", { name: "Models", exact: true })).toBeVisible()
})

test("keeps a local preview on refresh and restores saved values on request", async ({ page }) => {
  await setup(page)
  await navigate(page, "Model Providers")
  await chooseModel(page)
  await page.route("**/api/settings", (route) =>
    route.fulfill({
      json: {
        revision: 2,
        applied: 2,
        status: "applied",
        policy: { ...policy, thinking: "low" },
      },
    }),
  )
  await page.getByRole("button", { name: "Refresh settings", exact: true }).click()
  await expect(page.getByRole("button", { name: /^Model: / })).toHaveText(/Other model/)
  await page.getByRole("button", { name: "Use saved selection", exact: true }).click()
  await expect(page.getByRole("button", { name: /^Model: / })).toHaveText(/Test/)
  await expect(page.getByRole("combobox", { name: "Thinking level" })).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Models", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Edit bot model", exact: true }).click()
  await expect(thinkingLevel(page)).toContainText("low")
})

for (const models of [[], ["fixture/test"], ["fixture/test", "fixture/other"]]) {
  test(`does not infer a bot model from ${models.length} allowed models or local credentials`, async ({
    page,
  }) => {
    await setup(page, { initial: { model: null, models } })
    let mutations = 0
    page.on("request", (r) => {
      if (r.method() !== "GET") mutations++
    })
    await navigateSection(page, "Model Providers")
    await expect(botModel(page)).toContainText("Not configured")
    await expect(thinkingLevel(page)).toBeDisabled()
    await expect(thinkingLevel(page)).toContainText("off")
    await expect(page.locator("#model-availability").getByRole("checkbox")).toHaveCount(
      models.length,
    )
    await openProviderDetail(page)
    await expect(page.getByRole("button", { name: /^Model: / })).toHaveText(/Choose model/)
    await expect(page.getByRole("button", { name: "Add to allowed models" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Review and save changes" })).toHaveCount(0)
    expect(mutations).toBe(0)
  })
}

test("manages allowed models from multiple providers together without clearing the active selection", async ({
  page,
}) => {
  await setup(page, { initial: { models: ["fixture/test", "missing/other"], thinking: "low" } })
  await navigateSection(page, "Model Providers")
  const models = page.locator("#model-availability")
  await expect(models.getByRole("checkbox", { name: "fixture/test" })).toBeChecked()
  const missing = models.getByRole("checkbox", { name: "missing/other" })
  await expect(missing).toBeChecked()
  await missing.uncheck()
  await expect(botModel(page)).toContainText("Test")
  await expect(thinkingLevel(page)).toContainText("low")
  await page.getByRole("button", { name: "Review and save changes" }).click()
  expect(await confirmSettings(page)).toEqual({
    revision: 1,
    policy: { ...policy, thinking: "low" },
  })
})

test("retains an unavailable saved provider instead of choosing a configured replacement", async ({
  page,
}) => {
  await setup(page, { initial: { models: ["missing/test"], model: "missing/test" } })
  await navigateSection(page, "Model Providers")
  await expect(botModel(page)).toContainText("missing/test")
  await expect(thinkingLevel(page)).toBeDisabled()
  await openProviderDetail(page, "missing")
  await expect(page.getByRole("heading", { name: "missing", exact: true })).toBeVisible()
  await expect(page.getByText("The selected provider missing", { exact: false })).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Add to allowed models", exact: true }),
  ).toHaveCount(0)
})

test("searches built-in catalogs and adds only the selected model", async ({ page }) => {
  await setup(page)
  await navigate(page, "Model Providers")
  await chooseProvider(page)
  await expect(page.getByLabel("Provider ID", { exact: true })).not.toBeVisible()
  await chooseModel(page)
  await expect(page.getByText("No reasoning", { exact: true })).toBeVisible()
  await expect(page.getByRole("combobox", { name: "Thinking level" })).toHaveCount(0)
  await page.getByRole("button", { name: "Add to allowed models", exact: true }).click()
  await expect(page.getByRole("alertdialog")).toHaveCount(0)
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  expect(await confirmSettings(page)).toEqual({
    revision: 1,
    policy: { ...policy, models: ["fixture/test", "fixture/other"] },
  })
  await page.locator(".saved-settings-details > summary").click()
  await expect(page.getByText("Settings saved and applied.", { exact: true })).toBeVisible()
})

test("sets bot thinking only after explicit selection and confirmation", async ({ page }) => {
  await setup(page)
  await navigateSection(page, "Model Providers")
  await thinkingLevel(page).click()
  await expect(page.getByRole("option", { name: "high", exact: true })).toHaveCount(0)
  await page.getByRole("option", { name: "low", exact: true }).click()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  await expect(page.getByRole("alertdialog")).toContainText("Thinking level")
  expect(await confirmSettings(page)).toEqual({
    revision: 1,
    policy: { ...policy, thinking: "low" },
  })
})

test("opens a single API-key method directly and preserves model selection after refresh", async ({
  page,
}) => {
  await setup(page)
  await page.route("**/api/inventory", (route) =>
    route.fulfill({
      json: { ...inventory, providers: [{ ...inventory.providers[0], oauth: false }] },
    }),
  )
  await page.reload()
  await navigate(page, "Model Providers")
  await chooseProvider(page)
  await chooseModel(page)
  await page.getByRole("button", { name: "Configure authentication" }).click()
  await expect(page.getByRole("button", { name: "Sign in with account" })).toHaveCount(0)
  await page.getByLabel("API key", { exact: true }).fill("fixture-secret")
  const saving = page.waitForRequest((r) => r.url().endsWith("/api/providers/fixture/credential"))
  await page.getByRole("button", { name: "Save API key", exact: true }).click()
  expect((await saving).postDataJSON()).toEqual({ key: "fixture-secret", revision: 1 })
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Model: / })).toHaveText(/Other model/)
  await page.locator(".saved-settings-details > summary").click()
  await expect(page.getByText("Saved revision applied.", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Configure authentication" }).click()
  await expect(page.getByLabel("API key", { exact: true })).toHaveValue("")
})

test("blocks credentials but allows staging models alongside pending tool changes", async ({
  page,
}) => {
  await setup(page)
  await navigate(page, "Tool permissions")
  await page.getByRole("checkbox", { name: "Allow tool bash", exact: true }).check()
  await navigate(page, "Model Providers")
  await chooseProvider(page)
  await chooseModel(page)
  await expect(page.getByRole("button", { name: "Configure authentication" })).toBeDisabled()
  await page.getByRole("button", { name: "Add to allowed models", exact: true }).click()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  const review = page.getByRole("alertdialog")
  await expect(review).toContainText("Authorized tools: 1 added, 0 removed")
  await expect(review).toContainText("Add allowed model: fixture/other")
  await review.getByRole("button", { name: "Cancel", exact: true }).click()
  await navigate(page, "Tool permissions")
  await expect(page.getByRole("checkbox", { name: "Allow tool bash", exact: true })).toBeChecked()
})

test("retains the selected model after a revision conflict", async ({ page }) => {
  await setup(page)
  await page.route("**/api/settings", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ status: 409, json: { error: "Settings changed; reload before saving" } })
      : route.fallback(),
  )
  await navigate(page, "Model Providers")
  await chooseProvider(page)
  await chooseModel(page)
  await page.getByRole("button", { name: "Add to allowed models", exact: true }).click()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  await page.getByRole("button", { name: "Save changes", exact: true }).click()
  await expect(page.getByRole("alert")).toContainText("Settings changed")
  await expect(page.getByRole("button", { name: /^Model: / })).toHaveText(/Other model/)
})

test("opens account-only authentication directly and cancels it on Escape", async ({ page }) => {
  await setup(page)
  await page.route("**/api/inventory", (route) =>
    route.fulfill({
      json: { ...inventory, providers: [{ ...inventory.providers[0], apiKey: false }] },
    }),
  )
  const id = "c".repeat(43)
  let cancelled = false
  await page.route("**/api/settings", (route) =>
    cancelled
      ? route.fulfill({ json: { revision: 2, applied: 2, status: "applied", policy } })
      : route.fallback(),
  )
  await page.route("**/api/providers/fixture/oauth", (route) => route.fulfill({ json: { id } }))
  await page.route(`**/api/oauth/${id}`, (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({ cancel: true })
      cancelled = true
    }
    return route.fulfill({
      json: {
        status: "pending",
        event: { type: "auth", verificationUri: "https://example.test/device", userCode: "ABCD" },
      },
    })
  })
  await page.reload()
  await navigate(page, "Model Providers")
  await chooseProvider(page)
  await page.getByRole("button", { name: "Configure authentication" }).click()
  await expect(page.getByRole("link", { name: "Open provider sign-in" })).toHaveAttribute(
    "href",
    "https://example.test/device",
  )
  await expect(page.getByText("Verification code:")).toContainText("ABCD")
  await expect(page.getByRole("button", { name: "Use API key" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  expect(cancelled).toBe(true)
  await expect(page.getByRole("button", { name: "Configure authentication" })).toBeFocused()
  await page.locator(".saved-settings-details > summary").click()
  await expect(page.getByText("Settings saved and applied.", { exact: true })).toBeVisible()
})

test("keeps a failed login cancellation open until the server accepts it", async ({ page }) => {
  await setup(page)
  const id = "d".repeat(43)
  let rejectCancel = true
  await page.route("**/api/providers/fixture/oauth", (route) => route.fulfill({ json: { id } }))
  await page.route(`**/api/oauth/${id}`, (route) =>
    route.fulfill(
      route.request().method() === "POST" && rejectCancel
        ? { status: 500, json: { error: "Cancellation failed" } }
        : { json: { status: "pending" } },
    ),
  )
  await navigate(page, "Model Providers")
  await chooseProvider(page)
  await page.getByRole("button", { name: "Configure authentication" }).click()
  await page.getByRole("button", { name: "Sign in with account" }).click()
  await page.getByRole("button", { name: "Cancel provider login" }).click()
  await expect(page.getByRole("dialog")).toBeVisible()
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Cancellation failed")
  rejectCancel = false
  await page.getByRole("button", { name: "Cancel provider login" }).click()
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("shows host setup instead of unsupported login methods", async ({ page }) => {
  await setup(page)
  await page.route("**/api/inventory", (route) =>
    route.fulfill({
      json: {
        ...inventory,
        providers: [{ ...inventory.providers[0], apiKey: false, oauth: false, configured: false }],
      },
    }),
  )
  await page.reload()
  await navigate(page, "Model Providers")
  await chooseProvider(page)
  await expect(
    page.getByText("This provider uses host credentials.", { exact: false }),
  ).toBeVisible()
  await expect(page.getByRole("button", { name: "Configure authentication" })).toHaveCount(0)
})

test("keeps unavailable model selections visible instead of selecting a fallback", async ({
  page,
}) => {
  await setup(page)
  let removed = false
  await page.route("**/api/inventory", (route) =>
    route.fulfill({
      json: {
        ...inventory,
        providers: [
          {
            ...inventory.providers[0],
            oauth: false,
            models: removed ? [] : (inventory.providers[0]?.models ?? []),
          },
        ],
      },
    }),
  )
  await page.route("**/api/providers/fixture/credential", (route) => {
    removed = true
    return route.fulfill({ json: { ok: true } })
  })
  await page.reload()
  await navigate(page, "Model Providers")
  await chooseProvider(page)
  await chooseModel(page)
  await page.getByRole("button", { name: "Configure authentication" }).click()
  await page.getByLabel("API key", { exact: true }).fill("fixture-secret")
  await page.getByRole("button", { name: "Save API key", exact: true }).click()
  await expect(
    page.getByText("The selected model is no longer in the catalog.", { exact: false }),
  ).toBeVisible()
  await expect(page.getByRole("button", { name: /^Model: / })).toHaveText(/other/)
  await expect(
    page.getByRole("button", { name: "Add to allowed models", exact: true }),
  ).toHaveCount(0)
})

test("keeps removed approved models available to undo an unsaved edit", async ({ page }) => {
  await setup(page, { initial: { thinking: "low" } })
  await navigateSection(page, "Model Providers")
  await expect(page.locator("#model-availability")).toBeVisible()
  const approved = page.getByRole("checkbox", { name: "fixture/test", exact: true })
  await approved.uncheck()
  await expect(approved).not.toBeChecked()
  await approved.check()
  await expect(approved).toBeChecked()
  await expect(page.getByRole("checkbox", { name: "fixture/other", exact: true })).toHaveCount(0)
  await expect(botModel(page)).toContainText("Not configured")
  await expect(thinkingLevel(page)).toContainText("off")
  page.once("dialog", (dialog) => dialog.accept())
  await page.getByRole("button", { name: "Discard settings changes", exact: true }).click()
  await expect(botModel(page)).toContainText("Test")
  await expect(thinkingLevel(page)).toContainText("low")
})

test("requires an explicit supported thinking choice after catalog changes", async ({ page }) => {
  await setup(page, { initial: { thinking: "low" } })
  let changed = false
  await page.route("**/api/inventory", (route) =>
    route.fulfill({
      json: {
        ...inventory,
        providers: [
          {
            ...inventory.providers[0],
            oauth: false,
            models: inventory.providers[0]?.models.map((model) => ({
              ...model,
              thinking: changed ? ["off"] : model.thinking,
            })),
          },
        ],
      },
    }),
  )
  await page.route("**/api/providers/fixture/credential", (route) => {
    changed = true
    return route.fulfill({ json: { ok: true } })
  })
  await page.reload()
  await navigate(page, "Model Providers")
  await page.getByRole("button", { name: "Configure authentication", exact: true }).click()
  await page.getByLabel("API key", { exact: true }).fill("fixture-secret")
  await page.getByRole("button", { name: "Save API key", exact: true }).click()
  await page.getByRole("button", { name: "Back to providers", exact: true }).click()
  const thinking = thinkingLevel(page)
  await expect(thinking).toContainText("low")
  await expect(
    page.getByRole("alert").filter({ hasText: "Choose a supported thinking level" }),
  ).toBeVisible()
  await expect(page.locator("#save-status")).not.toContainText("unsaved change")
  await thinking.click()
  await page.getByRole("option", { name: "off", exact: true }).click()
  await expect(
    page.getByText("Choose a supported thinking level before saving.", { exact: true }),
  ).toHaveCount(0)
  await expect(
    page.getByRole("button", { name: "Review and save changes", exact: true }),
  ).toBeEnabled()
})

test("provider search works with the keyboard on narrow screens", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await setup(page)
  await navigate(page, "Model Providers")
  await chooseProvider(page)
  await page.getByRole("button", { name: /^Model: / }).click()
  const search = page.getByRole("combobox", { name: "Search model" })
  await search.fill("no-such-model")
  await expect(page.getByText("No matches.")).toBeVisible()
  await search.fill("")
  await search.press("ArrowDown")
  await search.press("Enter")
  await expect(page.getByRole("button", { name: /^Model: / })).toHaveText(/Other model/)
  await expect(page.getByRole("button", { name: /^Model: / })).toBeFocused()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
})

test("secret input is masked and credential removal needs confirmation", async ({ page }) => {
  await setup(page)
  await navigate(page, "Model Providers")
  await chooseProvider(page)
  await page.getByRole("button", { name: "Configure authentication" }).click()
  await page.getByRole("button", { name: "Use API key" }).click()
  await expect(page.getByLabel("API key", { exact: true })).toHaveAttribute("type", "password")
  await page.getByRole("button", { name: "Close", exact: true }).click()
  await page.getByRole("button", { name: "Remove credential", exact: true }).click()
  await expect(page.getByRole("alertdialog")).toContainText(
    "Ambient environment credentials are not removed",
  )
})
test("configures multiple custom models without exposing an existing key", async ({ page }) => {
  await setup(page)
  await navigate(page, "Model Providers")
  await openCustomEndpoint(page)
  await page.getByLabel("Provider ID", { exact: true }).fill("custom")
  await page.getByLabel("API base URL", { exact: true }).fill("https://models.example.test/v1")
  await page.getByLabel("Model ID (required for custom endpoint)").fill("one")
  await page.getByRole("button", { name: "Add / update model" }).click()
  await page.getByLabel("Model ID (required for custom endpoint)").fill("two")
  await page.getByRole("button", { name: "Set provider configuration" }).click()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  const saving = page.waitForRequest(
    (r) => r.url().endsWith("/api/settings") && r.method() === "PUT",
  )
  await page.getByRole("button", { name: "Save changes" }).click()
  expect(
    (await saving).postDataJSON().policy.providers[0].models.map((m: { id: string }) => m.id),
  ).toEqual(["one", "two"])
})

test("retains edits and reports revision conflicts", async ({ page }) => {
  await setup(page)
  await page.route("**/api/settings", async (route) => {
    if (route.request().method() === "PUT")
      await route.fulfill({
        status: 409,
        json: { error: "Settings changed; reload before saving" },
      })
    else await route.fallback()
  })
  await navigate(page, "Tool permissions")
  await page.getByRole("checkbox", { name: "Allow tool bash", exact: true }).check()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  await page.getByRole("button", { name: "Save changes" }).click()
  await expect(page.getByRole("alert")).toContainText("Settings changed")
  await expect(page.getByText(/\d+ unsaved changes?/).first()).toBeVisible()
  await expect(page.getByRole("checkbox", { name: "Allow tool bash", exact: true })).toBeChecked()
})

test("completes a browser-initiated provider interaction with a masked response", async ({
  page,
}) => {
  await setup(page)
  const id = "a".repeat(43)
  let status = "pending"
  await page.route("**/api/providers/fixture/oauth", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ revision: 1 })
    await route.fulfill({ json: { id } })
  })
  await page.route(`**/api/oauth/${id}`, async (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({ answer: "approved-fixture" })
      status = "completed"
      await route.fulfill({ json: { ok: true } })
    } else
      await route.fulfill({
        json: {
          status,
          ...(status === "pending"
            ? {
                event: {
                  type: "auth",
                  url: "https://example.test/login",
                  userCode: "fixture-code",
                },
                prompt: { type: "manual_code", message: "Enter fixture code" },
              }
            : {}),
        },
      })
  })
  await navigate(page, "Model Providers")
  await chooseProvider(page)
  await page.getByRole("button", { name: "Configure authentication" }).click()
  await page.getByRole("button", { name: "Sign in with account" }).click()
  await expect(page.getByRole("link", { name: "Open provider sign-in" })).toHaveAttribute(
    "href",
    "https://example.test/login",
  )
  const response = page.getByLabel("Provider login response")
  await expect(response).toHaveAttribute("type", "password")
  await response.fill("approved-fixture")
  await page.getByRole("button", { name: "Submit response" }).click()
  await expect(
    page.getByText("Provider authenticated. Your model selection is retained."),
  ).toBeVisible()
  await expect(page.getByLabel("Provider login response")).toHaveCount(0)
})

test("reports failed runtime application without claiming success", async ({ page }) => {
  await setup(page)
  await page.route("**/api/settings", (route) =>
    route.fulfill({ json: { revision: 2, applied: 1, status: "failed", policy } }),
  )
  await page.route("**/api/apply", (route) =>
    route.fulfill({ status: 500, json: { error: "Settings could not be applied" } }),
  )
  await page.reload()
  await expect(
    page.getByText("Saved, but application failed. Retry application.", { exact: true }),
  ).toBeVisible()
  await page.getByRole("button", { name: "Retry application" }).click()
  await expect(page.getByRole("alert")).toContainText("Settings could not be applied")
  await expect(
    page.getByText("Saved, but application failed. Retry application.", { exact: true }),
  ).toBeVisible()
})
test("uses masked MCP secret replacements instead of displaying them in JSON", async ({ page }) => {
  await setup(page)
  await navigate(page, "MCP connections")
  await page.getByLabel("MCP server name").fill("fixture")
  await page.getByText("Advanced server configuration JSON", { exact: true }).click()
  await page.getByLabel("Server configuration JSON").fill('{"command":"fixture-server"}')
  await page.getByText("Secrets (optional)", { exact: true }).click()
  await page.getByLabel("Secret field name").fill("TOKEN")
  const secret = page.getByLabel("New secret value")
  await expect(secret).toHaveAttribute("type", "password")
  await secret.fill("fixture-secret")
  await page.getByRole("button", { name: "Set pending secret replacement" }).click()
  await expect(secret).toHaveValue("")
  await expect(page.getByLabel("Server configuration JSON")).not.toHaveValue(/fixture-secret/)
  const saving = page.waitForRequest(
    (r) => r.url().endsWith("/api/mcp/fixture") && r.method() === "PUT",
  )
  await page.getByRole("button", { name: "Save connection" }).click()
  expect((await saving).postDataJSON().config.env.TOKEN).toBe("fixture-secret")
})

test("supports narrow layouts and keyboard dialog cancellation", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await setup(page)
  await navigate(page, "Tool permissions")
  await page.getByRole("checkbox", { name: "Allow tool bash", exact: true }).check()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("alertdialog")).toHaveCount(0)
  await expect(
    page.getByRole("button", { name: "Review and save changes", exact: true }),
  ).toBeFocused()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
})

test("keeps policy, MCP, and authentication save scopes separate", async ({ page }) => {
  await setup(page)
  const mutations: string[] = []
  page.on("request", (r) => {
    if (r.method() !== "GET") mutations.push(new URL(r.url()).pathname)
  })
  await navigate(page, "Access")
  await page.getByLabel("Telegram ID to approve").fill("43")
  await page.getByRole("button", { name: "Review approval" }).click()
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await navigate(page, "MCP connections")
  await page.getByLabel("MCP server name").fill("draft-server")
  await navigate(page, "Model Providers")
  await expect(page.getByRole("button", { name: "Configure authentication" })).toBeDisabled()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  await expect(page.getByRole("alertdialog")).toContainText(
    "MCP connections and provider authentication are saved separately",
  )
  const saving = page.waitForRequest(
    (r) => r.url().endsWith("/api/settings") && r.method() === "PUT",
  )
  await page.getByRole("button", { name: "Save changes", exact: true }).click()
  expect((await saving).postDataJSON().policy.privateUsers).toEqual([42, 43])
  await expect(page.getByText("MCP: Unsaved configuration", { exact: true })).toBeVisible()
  await navigate(page, "MCP connections")
  await expect(page.getByLabel("MCP server name")).toHaveValue("draft-server")
  expect(mutations).toEqual(["/api/settings"])
})

test("remembers an explicitly empty tool list and restores a single shared permission", async ({
  page,
}) => {
  await setup(page)
  await navigate(page, "Tool permissions")
  const tool = page.getByRole("checkbox", { name: "Allow tool read_url_content", exact: true })
  const review = page.getByRole("button", { name: "Review and save changes", exact: true })
  await expect(tool).toBeChecked()
  await expect(page.getByRole("checkbox", { name: /Inherit|Default chat|Globally/ })).toHaveCount(0)
  await tool.uncheck()
  await review.click()
  await expect(page.getByRole("alertdialog")).toContainText("Authorized tools: 0 added, 1 removed")
  expect(await confirmSettings(page)).toEqual({ revision: 1, policy: { ...policy, tools: [] } })
  await expect(review).toHaveCount(0)
  await page.reload()
  await navigate(page, "Tool permissions")
  await expect(tool).not.toBeChecked()
  await tool.check()
  await review.click()
  expect(await confirmSettings(page)).toEqual({ revision: 2, policy })
})

test("validates access rows without approving history or restoring removals", async ({ page }) => {
  await setup(page)
  await page.route("**/api/imports", (route) =>
    route.fulfill({
      json: [
        {
          name: "environment-access:5",
          report: { decisions: [{ id: 99, decision: "retain-denial" }] },
        },
      ],
    }),
  )
  await page.reload()
  await navigate(page, "Access")
  await page.getByLabel("Telegram ID to approve").fill("0")
  await page.getByRole("button", { name: "Review approval" }).click()
  await expect(page.getByRole("alert")).toContainText("non-zero whole-number")
  await page.getByRole("button", { name: "Clear ID input", exact: true }).click()
  await expect(page.getByLabel("Telegram ID to approve")).toBeFocused()
  await expect(page.getByRole("alert")).toHaveCount(0)
  await expect(accessRow(page, 99)).toHaveCount(0)
  await page.getByRole("button", { name: "Revoke access for ID 42", exact: true }).click()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  const saving = page.waitForRequest(
    (r) => r.url().endsWith("/api/settings") && r.method() === "PUT",
  )
  await page.getByRole("button", { name: "Save changes", exact: true }).click()
  expect((await saving).postDataJSON().policy.privateUsers).toEqual([])
})

test("retains unfinished editors across sections and guards reload and sign-out", async ({
  page,
}) => {
  await setup(page)
  await navigate(page, "Access")
  await page.getByLabel("Telegram ID to approve").fill("43")
  await expect(page.getByRole("button", { name: "Refresh settings", exact: true })).toBeDisabled()
  await navigateSection(page, "Model Providers")
  await navigate(page, "Access")
  await expect(page.getByLabel("Telegram ID to approve")).toHaveValue("43")
  const unloadPrevented = await page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  })
  expect(unloadPrevented).toBe(true)
  page.once("dialog", (dialog) => dialog.dismiss())
  await page.getByRole("button", { name: "Account", exact: true }).click()
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click()
  await expect(page.getByRole("button", { name: "Account", exact: true })).toBeVisible()
})

test("opens a legacy Defaults link at the only bot model editor", async ({ page }) => {
  await setup(page, { path: "/?section=Defaults#default-model-selection" })
  await expect(page.getByRole("link", { name: "Providers & models", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  )
  await expect(page.getByRole("link", { name: "Shared defaults" })).toHaveCount(0)
  await expect(page.getByRole("group", { name: "Allowed models", exact: true })).toBeVisible()
  await expect(page.getByRole("combobox", { name: "Chat model override" })).toHaveCount(0)
  await expect(botModel(page)).toBeVisible()
  await expect(thinkingLevel(page)).toBeVisible()
  await expect(page.getByRole("button", { name: /Reset all chats|Inherit/ })).toHaveCount(0)
})

test("shows readable audit and import summaries with raw details and server pagination", async ({
  page,
}) => {
  await setup(page)
  await page.route("**/api/imports", (route) =>
    route.fulfill({
      json: [
        {
          name: "models",
          report: { imported: 3, failedChatIds: [43], unscannedEntries: 2, reviewRequired: true },
        },
      ],
    }),
  )
  await page.route("**/api/audit?offset=0", (route) =>
    route.fulfill({
      json: Array.from({ length: 100 }, (_, id) => ({
        id,
        time: 1700000000000,
        actor: "42",
        operation: "settings.apply",
        revision: id + 1,
        outcome: id === 0 ? "failed" : "applied",
        target: "settings",
      })),
    }),
  )
  await page.reload()
  await navigate(page, "Audit")
  await expect(page.getByText("Review required at import")).toBeVisible()
  await expect(page.getByText(/3 model settings imported/)).toContainText("1 chat failed")
  await expect(
    page.getByRole("list", { name: "Configuration activity" }).getByRole("listitem").first(),
  ).toContainText("Settings application")
  await expect(
    page.getByRole("list", { name: "Configuration activity" }).getByRole("listitem").first(),
  ).toContainText("Actor42")
  await page.getByText("Raw audit record", { exact: true }).first().click()
  await expect(page.getByText(/"operation": "settings.apply"/).first()).toBeVisible()
  const older = page.waitForRequest("**/api/audit?offset=100")
  await page.getByRole("button", { name: "Older", exact: true }).click()
  await older
  await expect(page.getByText("No audit records on this page.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Newer", exact: true })).toBeEnabled()
})

test("edits MCP fields without exposing secrets and preserves omitted replacement values", async ({
  page,
}) => {
  await setup(page)
  await page.route("**/api/inventory", (route) =>
    route.fulfill({
      json: {
        ...inventory,
        mcp: [
          {
            name: "existing",
            enabled: true,
            exposure: "codemode",
            connection: "not tested",
            tools: ["mcp_existing_read"],
            env: { OLD_TOKEN: null, TOKEN: null },
            headers: { Authorization: null },
          },
        ],
      },
    }),
  )
  await page.reload()
  await navigate(page, "MCP connections")
  await closeConnectionEditor(page)
  const row = page.getByRole("region", { name: "existing connection", exact: true })
  await expect(
    row.getByText("Connection test", { exact: true }).locator("..").locator("dd .status-label"),
  ).toHaveText("Unknown")
  await page.getByRole("button", { name: "Edit fields for existing", exact: true }).click()
  await expect(page.getByLabel("Server configuration JSON")).toHaveValue("{}")
  await page.getByText("Secrets (optional)", { exact: true }).click()
  await page.getByLabel("Secret field name").fill("TOKEN")
  await page.getByLabel("New secret value").fill("replacement-fixture")
  await expect(page.getByRole("button", { name: "Save connection" })).toBeDisabled()
  await page.getByRole("button", { name: "Set pending secret replacement" }).click()
  const saving = page.waitForRequest(
    (r) => r.url().endsWith("/api/mcp/existing") && r.method() === "PUT",
  )
  await page.getByRole("button", { name: "Save connection" }).click()
  const config = (await saving).postDataJSON().config
  expect(config).toEqual({ env: { OLD_TOKEN: null, TOKEN: "replacement-fixture" } })
  expect(config).not.toHaveProperty("headers")
  await expect(page.getByLabel("Server configuration JSON")).not.toHaveValue(/replacement-fixture/)
  await expect(page.getByText("MCP: Unsaved configuration", { exact: true })).toHaveCount(0)
})

test("never saves plaintext secrets from the advanced JSON editor", async ({ page }) => {
  await setup(page)
  let saves = 0
  page.on("request", (r) => {
    if (r.url().endsWith("/api/mcp/new") && r.method() === "PUT") saves++
  })
  await navigate(page, "MCP connections")
  await page.getByLabel("MCP server name").fill("new")
  await page.getByText("Advanced server configuration JSON", { exact: true }).click()
  await page.getByLabel("Server configuration JSON").fill('{"env":{"TOKEN":"unsafe-fixture"}}')
  await expect(page.getByRole("button", { name: "Save connection" })).toBeDisabled()
  await expect(page.getByRole("alert")).toContainText(
    "Use the masked field for secret replacements",
  )
  expect(saves).toBe(0)
  await expect(page.getByText("MCP: Unsaved configuration", { exact: true })).toBeVisible()
})

test("clears the bot model and resets thinking only through an explicit confirmation", async ({
  page,
}) => {
  await setup(page, { initial: { thinking: "low" } })
  await navigateSection(page, "Model Providers")
  const clear = page.getByRole("button", { name: "Clear bot model", exact: true })
  await clear.click()
  await expect(page.getByRole("alertdialog")).toContainText(
    "Allowed models and credentials will not change.",
  )
  await page.keyboard.press("Escape")
  await expect(botModel(page)).toContainText("Test")
  await expect(thinkingLevel(page)).toContainText("low")
  await clear.click()
  await page.getByRole("button", { name: "Clear model in draft", exact: true }).click()
  await expect(botModel(page)).toContainText("Not configured")
  await expect(thinkingLevel(page)).toContainText("off")
  await expect(page.getByRole("checkbox", { name: "fixture/test", exact: true })).toBeChecked()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  expect(await confirmSettings(page)).toEqual({ revision: 1, policy: { ...policy, model: null } })
})

test("locks configuration inputs while policy submission is in flight", async ({ page }) => {
  await setup(page)
  let finish!: () => void
  const waiting = new Promise<void>((resolve) => {
    finish = resolve
  })
  await page.route("**/api/settings", async (route) => {
    if (route.request().method() === "PUT") await waiting
    await route.fallback()
  })
  await navigate(page, "Access")
  await page.getByRole("button", { name: "Revoke access for ID 42" }).click()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  await page.getByRole("button", { name: "Save changes", exact: true }).click()
  await expect(page.getByLabel("Telegram ID to approve")).toBeDisabled()
  await expect(page.getByText("Operation in progress…", { exact: true })).toBeVisible()
  finish()
  await expect(page.getByLabel("Telegram ID to approve")).toBeEnabled()
  await expect(page.getByText("Settings saved and applied.", { exact: true })).toBeVisible()
})

test("clears unstaged secrets when an unnamed MCP draft is discarded", async ({ page }) => {
  await setup(page)
  await navigate(page, "MCP connections")
  await page.getByText("Secrets (optional)", { exact: true }).click()
  await page.getByLabel("Secret field name").fill("TOKEN")
  await page.getByLabel("New secret value").fill("discard-fixture")
  page.once("dialog", (dialog) => dialog.accept())
  await page.getByRole("button", { name: "Discard MCP draft", exact: true }).click()
  await expect(page.getByLabel("Secret field name")).toHaveValue("")
  await expect(page.getByLabel("New secret value")).toHaveValue("")
  await expect(page.getByRole("button", { name: "Refresh settings", exact: true })).toBeEnabled()
})

for (const control of ["Reasoning supported", "Image input supported", "API"] as const) {
  test(`guards unsaved custom provider edits made only through ${control}`, async ({ page }) => {
    await setup(page)
    const custom = {
      id: "custom",
      enabled: true,
      baseUrl: "https://models.example.test/v1",
      api: "openai-completions",
      models: [
        {
          id: "one",
          name: "One",
          reasoning: false,
          image: false,
          contextWindow: 128000,
          maxTokens: 8192,
        },
      ],
    }
    await page.route("**/api/settings", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            json: {
              revision: 1,
              applied: 1,
              status: "applied",
              policy: { ...policy, providers: [custom] },
            },
          })
        : route.fallback(),
    )
    await page.reload()
    await navigate(page, "Model Providers", "custom")
    await openCustomEndpoint(page, true)
    await page.getByRole("button", { name: "Edit model one", exact: true }).click()
    await expect(page.getByRole("button", { name: "Refresh settings", exact: true })).toBeEnabled()
    if (control === "API") {
      await page.getByText("Advanced protocol", { exact: true }).click()
      await page.getByRole("combobox", { name: "API", exact: true }).click()
      await page.getByRole("option", { name: "openai-responses", exact: true }).click()
    } else {
      await page.getByText("Advanced model metadata", { exact: true }).click()
      await page.getByRole("checkbox", { name: control, exact: true }).check()
    }
    await expect(page.getByRole("button", { name: "Refresh settings", exact: true })).toBeDisabled()
    expect(
      await page.evaluate(() => {
        const event = new Event("beforeunload", { cancelable: true })
        window.dispatchEvent(event)
        return event.defaultPrevented
      }),
    ).toBe(true)
    const dialog = page.waitForEvent("dialog")
    await page.getByRole("button", { name: "Account", exact: true }).click()
    const signingOut = page.getByRole("menuitem", { name: "Sign out", exact: true }).click()
    const warning = await dialog
    expect(warning.message()).toBe("Discard pending changes and leave?")
    await warning.dismiss()
    await signingOut
    await page.getByRole("button", { name: "Set provider configuration", exact: true }).click()
    await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
    const saving = page.waitForRequest(
      (r) => r.url().endsWith("/api/settings") && r.method() === "PUT",
    )
    await page.getByRole("button", { name: "Save changes", exact: true }).click()
    const saved = (await saving).postDataJSON().policy.providers[0]
    expect(saved.api).toBe(control === "API" ? "openai-responses" : "openai-completions")
    expect(saved.models[0].reasoning).toBe(control === "Reasoning supported")
    expect(saved.models[0].image).toBe(control === "Image input supported")
  })
}

for (const scenario of [
  { name: "clears a matching MCP draft after deletion", draft: "obsolete", fails: false },
  { name: "retains a different MCP draft after deletion", draft: "other", fails: false },
  { name: "retains the matching MCP draft when deletion fails", draft: "obsolete", fails: true },
]) {
  test(scenario.name, async ({ page }) => {
    await setup(page)
    let deleted = false
    await page.route("**/api/inventory", (route) =>
      route.fulfill({
        json: {
          ...inventory,
          mcp: ["obsolete", "other"]
            .filter((name) => !deleted || name !== "obsolete")
            .map((name) => ({
              name,
              enabled: true,
              exposure: "codemode",
              connection: "not tested",
              tools: [],
              env: {},
              headers: {},
            })),
        },
      }),
    )
    await page.route("**/api/mcp/obsolete", (route) => {
      expect(route.request().method()).toBe("DELETE")
      expect(route.request().postDataJSON()).toEqual({ revision: 1 })
      if (scenario.fails) return route.fulfill({ status: 500, json: { error: "Deletion failed" } })
      deleted = true
      return route.fulfill({ json: { ok: true } })
    })
    await page.reload()
    await navigate(page, "MCP connections")
    await closeConnectionEditor(page)
    await page
      .getByRole("button", { name: `Edit fields for ${scenario.draft}`, exact: true })
      .click()
    await openMcpJson(page)
    await page.getByLabel("Server configuration JSON").fill('{"enabled":false}')
    await page.getByText("Secrets (optional)", { exact: true }).click()
    await page.getByLabel("Secret field name").fill("TOKEN")
    await page.getByLabel("New secret value").fill("pending-fixture")
    await page.getByRole("button", { name: "Set pending secret replacement", exact: true }).click()
    await closeConnectionEditor(page)
    await page.getByRole("button", { name: "Actions for obsolete", exact: true }).click()
    await page.getByRole("menuitem", { name: "Delete obsolete", exact: true }).click()
    await page.getByRole("button", { name: "Delete server and apply", exact: true }).click()
    if (scenario.fails) await expect(page.getByRole("alert")).toContainText("Deletion failed")
    else
      await expect(
        page.getByRole("button", { name: "Actions for obsolete", exact: true }),
      ).toHaveCount(0)
    if (scenario.draft === "obsolete" && !scenario.fails) {
      await expect(page.getByText("MCP: Unsaved configuration", { exact: true })).toHaveCount(0)
      await expect(page.getByLabel("MCP server name")).toHaveValue("")
      await expect(page.getByLabel("Server configuration JSON")).toHaveValue("{}")
      await expect(page.getByText("Pending secret fields:", { exact: false })).toHaveCount(0)
      await expect(
        page.getByRole("button", { name: "Refresh settings", exact: true }),
      ).toBeEnabled()
    } else {
      await expect(page.getByText("MCP: Unsaved configuration", { exact: true })).toBeVisible()
      await expect(page.getByLabel("MCP server name")).toHaveValue(scenario.draft)
      await expect(page.getByLabel("Server configuration JSON")).toHaveValue('{"enabled":false}')
      await expect(page.getByText("Pending secret fields:", { exact: false })).toContainText(
        "TOKEN",
      )
      await expect(
        page.getByRole("button", { name: "Refresh settings", exact: true }),
      ).toBeEnabled()
    }
    expect(
      await page.evaluate(() => {
        const event = new Event("beforeunload", { cancelable: true })
        window.dispatchEvent(event)
        return event.defaultPrevented
      }),
    ).toBe(scenario.draft !== "obsolete" || scenario.fails)
  })
}

for (const method of ["PUT", "DELETE"] as const) {
  test(`reloads saved state without discarding an MCP draft after ${method} application fails`, async ({
    page,
  }) => {
    await setup(page)
    let revision = 1
    let status = "applied"
    let attempts = 0
    await page.route("**/api/settings", (route) =>
      route.fulfill({
        json: { revision, applied: status === "applied" ? revision : revision - 1, status, policy },
      }),
    )
    await page.route("**/api/inventory", (route) =>
      route.fulfill({
        json: {
          ...inventory,
          mcp:
            method === "DELETE" && revision > 1
              ? []
              : [
                  {
                    name: "existing",
                    enabled: true,
                    exposure: "codemode",
                    connection: "not tested",
                    tools: [],
                    env: { TOKEN: null },
                    headers: {},
                  },
                ],
        },
      }),
    )
    await page.route("**/api/mcp/existing", (route) => {
      expect(route.request().method()).toBe(method)
      expect(route.request().postDataJSON().revision).toBe(1)
      if (method === "PUT")
        expect(route.request().postDataJSON().config.env.TOKEN).toBe("uncertain-fixture")
      attempts++
      revision = 2
      status = "failed"
      return route.fulfill({ status: 500, json: { error: "Application failed after saving" } })
    })
    await page.route("**/api/apply", (route) => {
      expect(route.request().method()).toBe("POST")
      status = "applied"
      return route.fulfill({ json: { ok: true } })
    })
    await page.reload()
    await navigate(page, "MCP connections")
    await closeConnectionEditor(page)
    await closeConnectionEditor(page)
    await page.getByRole("button", { name: "Edit fields for existing", exact: true }).click()
    await openMcpJson(page)
    await page.getByLabel("Server configuration JSON").fill('{"enabled":false}')
    await page.getByText("Secrets (optional)", { exact: true }).click()
    await page.getByLabel("Secret field name").fill("TOKEN")
    await page.getByLabel("New secret value").fill("uncertain-fixture")
    await page.getByRole("button", { name: "Set pending secret replacement", exact: true }).click()
    if (method === "PUT")
      await page.getByRole("button", { name: "Save connection", exact: true }).click()
    else {
      await closeConnectionEditor(page)
      await page.getByRole("button", { name: "Actions for existing", exact: true }).click()
      await page.getByRole("menuitem", { name: "Delete existing", exact: true }).click()
      await page.getByRole("button", { name: "Delete server and apply", exact: true }).click()
    }
    await expect(page.getByRole("alert")).toContainText("Application failed after saving")
    await expect(page.getByRole("button", { name: "Refresh settings", exact: true })).toBeEnabled()
    await page.getByRole("button", { name: "Refresh settings", exact: true }).click()
    await expect(
      page.getByText("Saved, but application failed. Retry application.", { exact: true }),
    ).toBeVisible()
    await page.getByText("Revision details", { exact: true }).click()
    await expect(page.getByText("Saved 2 · Applied 1 · failed", { exact: false })).toBeVisible()
    const checkDraft = async () => {
      await expect(page.getByLabel("MCP server name")).toHaveValue("existing")
      await expect(page.getByLabel("Server configuration JSON")).toHaveValue('{"enabled":false}')
      await expect(page.getByText("MCP: Unsaved configuration", { exact: true })).toBeVisible()
      await expect(page.getByText("Pending secret fields:", { exact: false })).toContainText(
        "TOKEN",
      )
      await expect(page.getByLabel("Server configuration JSON")).not.toHaveValue(
        /uncertain-fixture/,
      )
      expect(
        await page.evaluate(() => {
          const event = new Event("beforeunload", { cancelable: true })
          window.dispatchEvent(event)
          return event.defaultPrevented
        }),
      ).toBe(true)
    }
    await checkDraft()
    await page.getByRole("button", { name: "Retry application", exact: true }).click()
    await page.locator(".saved-settings-details > summary").click()
    await expect(page.getByText("Saved revision applied.", { exact: true })).toBeVisible()
    await checkDraft()
    expect(attempts).toBe(1)
  })
}

for (const destination of ["Tool permissions", "Chats"]) {
  test(`closes model search on navigation to ${destination} and focuses the visible heading`, async ({
    page,
  }) => {
    await setup(page)
    await navigate(page, "Model Providers")
    await page.getByRole("button", { name: /^Model: / }).click()
    await expect(page.getByRole("dialog", { name: "Choose model" })).toBeVisible()
    const navigation = page.getByRole("link", {
      name: sectionLabel(destination),
      exact: true,
    })
    await navigation.click()
    await expect(page.getByRole("dialog", { name: "Choose model" })).toHaveCount(0)
    const heading = page.getByRole("heading", {
      name: sectionLabel(destination),
      exact: true,
    })
    await expect(heading).toBeFocused()
    await expect(heading).toBeInViewport({ ratio: 1 })
    await navigate(page, "Model Providers")
    await expect(page.getByRole("dialog", { name: "Choose model" })).toHaveCount(0)
  })
}

test("dismisses retained model selectors with Escape and outside click", async ({ page }) => {
  await setup(page)
  await navigate(page, "Model Providers")
  const trigger = page.getByRole("button", { name: /^Model: / })
  await trigger.click()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog", { name: "Choose model" })).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await trigger.click()
  await page.getByRole("heading", { name: "Providers & models", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "Choose model" })).toHaveCount(0)
})

test("closes model search on navigation without clearing its model draft", async ({ page }) => {
  await setup(page)
  await navigate(page, "Model Providers")
  await chooseModel(page)
  await page.getByRole("button", { name: /^Model: / }).click()
  await navigate(page, "Chats")
  await expect(page.getByRole("dialog", { name: "Choose model", exact: true })).toHaveCount(0)
  await navigate(page, "Model Providers")
  await expect(page.getByRole("button", { name: /^Model: / })).toContainText("Other")
})

test("searches approved names or complete IDs, including unnamed rows on narrow screens", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await setup(page, {
    initial: { groups: [-100], privateUsers: [42, 142] },
    chats: [
      { id: 42, name: "42", type: "private" },
      { id: -100, name: "", type: "supergroup" },
      { id: 142, name: "Example Member", type: "private" },
      { id: 90, name: "Unapproved", type: "private" },
    ],
  })
  await expect(accessRow(page, 142)).toContainText("Example Member")
  await expect(accessRow(page, 42)).toContainText("Unnamed chat")
  const search = page.getByRole("searchbox", { name: "Search chats", exact: true })
  for (const query of ["Unapproved", "-10"]) {
    await search.fill(query)
    await expect(page.getByText("No chats match this search", { exact: true })).toBeVisible()
    await expect(accessTable(page).getByRole("rowheader")).toHaveCount(0)
  }
  await search.fill("42")
  await expect(accessTable(page).getByRole("rowheader")).toHaveCount(1)
  await expect(accessRow(page, 42)).toBeVisible()
  await search.fill("meMBer")
  await expect(accessRow(page, 142)).toBeVisible()
  await search.fill("-100")
  await expect(accessRow(page, -100)).toContainText("Unnamed chat")
  await expect(accessRow(page, -100)).toContainText("Supergroup")
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test("keeps saved and draft access distinct, discarding edits without implicit writes", async ({
  page,
}) => {
  await setup(page, { initial: { pausedChatIds: [42] } })
  const writes: string[] = []
  page.on("request", (request) => {
    if (request.method() !== "GET") writes.push(request.url())
  })
  const row = accessRow(page, 42)
  await expect(row).toContainText("Saved: Paused")
  await row.getByRole("button", { name: "Resume ID 42" }).click()
  await expect(row).toContainText("Saved: Paused")
  await expect(row).toContainText("Draft: Enabled")
  await expect(page.getByText("1 unsaved change", { exact: true })).toBeVisible()
  page.once("dialog", (dialog) => dialog.accept())
  await page.getByRole("button", { name: "Discard settings changes", exact: true }).click()
  await expect(row.getByRole("button", { name: "Resume ID 42" })).toBeVisible()
  await expect(row).not.toContainText("Draft:")
  expect(writes).toEqual([])
})

test("pages 20 approved rows locally, retaining drafts while searching all metadata pages", async ({
  page,
}) => {
  const chats = Array.from({ length: 101 }, (_, index) => ({
    id: index + 1,
    name: index === 100 ? "Next page chat" : `Member ${index + 1}`,
    type: "private",
  }))
  const settings: string[] = []
  const offsets: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname === "/api/settings") settings.push(request.method())
    if (url.pathname === "/api/chats") offsets.push(url.search)
  })
  await setup(page, {
    initial: { privateUsers: [101, ...Array.from({ length: 20 }, (_, i) => i + 1)] },
    chats,
  })
  const table = accessTable(page)
  await expect(table.getByRole("rowheader")).toHaveCount(20)
  await expect(table.getByRole("rowheader").first()).toContainText("Member 1")
  await expect(table.getByRole("rowheader").last()).toContainText("Member 20")
  await page.getByRole("button", { name: "Revoke access for ID 1", exact: true }).click()
  const pages = page.getByRole("navigation", { name: "Chat pages" })
  await pages.getByRole("button", { name: "Next" }).click()
  await expect(table.getByRole("rowheader")).toHaveCount(1)
  await expect(accessRow(page, 101)).toContainText("Next page chat")
  await expect(pages.getByRole("button", { name: "Next" })).toBeDisabled()
  await pages.getByRole("button", { name: "Previous" }).click()
  const search = page.getByRole("searchbox", { name: "Search chats" })
  await search.fill("next page")
  await expect(accessRow(page, 101)).toBeVisible()
  await expect(pages).toHaveCount(0)
  await search.fill("")
  await expect(accessRow(page, 1)).toContainText("Draft: Revoked")
  await page.getByRole("button", { name: "Undo changes for ID 1", exact: true }).click()
  await expect(
    page.getByRole("button", { name: "Review and save changes", exact: true }),
  ).toHaveCount(0)
  expect(offsets).toEqual(["?offset=0", "?offset=100"])
  expect(settings).toEqual(["GET"])
})

test("limits metadata reads to 1,000 entries while keeping approved IDs beyond the limit actionable", async ({
  page,
}) => {
  const offsets: number[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname === "/api/chats") offsets.push(Number(url.searchParams.get("offset")))
  })
  await setup(page, {
    initial: { privateUsers: [1000, 1001] },
    chats: Array.from({ length: 1001 }, (_, index) => ({
      id: index + 1,
      name: `Member ${index + 1}`,
      type: "private",
    })),
  })
  await expect(accessRow(page, 1000)).toContainText("Member 1000")
  await expect(accessRow(page, 1001)).toContainText("Unnamed chat")
  await accessRow(page, 1001).getByRole("button", { name: "Pause ID 1001" }).click()
  await expect(accessRow(page, 1001)).toContainText("Draft: Paused")
  expect(offsets).toEqual([0, 100, 200, 300, 400, 500, 600, 700, 800, 900])
})

test("policy discard leaves provider and MCP drafts unchanged", async ({ page }) => {
  await setup(page)
  await navigate(page, "Model Providers")
  await chooseModel(page)
  await navigate(page, "MCP connections")
  await page.getByLabel("MCP server name", { exact: true }).fill("local-draft")
  await navigate(page, "Access")
  await page.getByRole("button", { name: "Revoke access for ID 42", exact: true }).click()
  page.once("dialog", (dialog) => dialog.accept())
  await page.getByRole("button", { name: "Discard settings changes", exact: true }).click()
  await expect(
    page.getByRole("button", { name: "Revoke access for ID 42", exact: true }),
  ).toBeVisible()
  await navigate(page, "MCP connections")
  await expect(page.getByLabel("MCP server name", { exact: true })).toHaveValue("local-draft")
  await navigate(page, "Model Providers")
  await expect(page.getByRole("button", { name: /^Model: / })).toContainText("Other")
})

test("access remains editable while metadata loads, fails, and recovers on retry", async ({
  page,
}) => {
  await setup(page)
  await expect(accessRow(page, 42)).toContainText("Fixture chat")
  let finish!: () => void
  const wait = new Promise<void>((resolve) => {
    finish = resolve
  })
  await page.route("**/api/chats?*", async (route) => {
    await wait
    await route.fulfill({ status: 500, json: { error: "Chat list unavailable" } })
  })
  await page.reload()
  await expect(page.getByLabel("Telegram ID to approve", { exact: true })).toBeEnabled()
  await expect(accessRow(page, 42)).toContainText("Unnamed chat")
  await page.getByRole("button", { name: "Pause ID 42" }).click()
  finish()
  await expect(page.getByRole("alert")).toContainText("Could not read chat metadata. Retry chats.")
  await expect(accessRow(page, 42)).toContainText("Draft: Paused")
  await page.route("**/api/chats?*", (route) =>
    chatResponse(route, [{ id: 42, name: "Recovered name", type: "private" }]),
  )
  await page.getByRole("button", { name: "Retry chat metadata", exact: true }).click()
  await expect(accessRow(page, 42)).toContainText("Recovered name")
  await expect(accessRow(page, 42)).toContainText("Draft: Paused")
  await expect(page.getByRole("alert")).toHaveCount(0)
})

for (const missingProvider of [false, true]) {
  test(`retains the bot model when its provider is ${missingProvider ? "missing" : "disabled"} without claiming authentication failed`, async ({
    page,
  }) => {
    await setup(page, {
      initial: {
        providers: missingProvider ? [] : [{ id: "fixture", enabled: false, models: [] }],
      },
    })
    await page.route("**/api/inventory", (route) =>
      route.fulfill({
        json: { ...inventory, providers: missingProvider ? [] : inventory.providers },
      }),
    )
    await page.reload()
    await navigateSection(page, "Model Providers")
    await expect(botModel(page)).toContainText("fixture/test (unavailable)")
    await expect(thinkingLevel(page)).toBeDisabled()
    await expect(page.getByRole("checkbox", { name: "fixture/test", exact: true })).toBeChecked()
    const status = page.getByRole("region", { name: "Bot model setup" })
    await expect(status).toContainText("Model unavailable")
    await expect(status).not.toContainText("Authentication failed")
    await expect(status.getByRole("button", { name: "Configure provider" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Review and save changes" })).toHaveCount(0)
  })
}

test("merges private, group and channel access by numeric ID, not directory order", async ({
  page,
}, testInfo) => {
  await setup(page, {
    initial: { groups: [-100, -200], pausedChatIds: [-100], privateUsers: [42, 9] },
    chats: [
      { id: 42, name: "Fixture chat", type: "private" },
      { id: -100, name: "Team", type: "supergroup" },
      { id: -200, name: "News", type: "channel" },
      { id: -300, name: "Not approved", type: "group" },
    ],
  })
  const table = accessTable(page)
  await expect(table.getByRole("rowheader").locator("code")).toHaveText(["-200", "-100", "9", "42"])
  await expect(accessRow(page, -200)).toContainText("News")
  await expect(accessRow(page, -200)).toContainText("Channel")
  await expect(accessRow(page, -100)).toContainText("Team")
  await expect(accessRow(page, -100)).toContainText("Saved: Paused")
  await expect(accessRow(page, 9)).toContainText("Unnamed chat")
  await expect(accessRow(page, 42)).toContainText("Private")
  await expect(table).not.toContainText("Not approved")
  await page.screenshot({ path: testInfo.outputPath("desktop.png"), fullPage: true })
})

test("keeps chat search and access drafts through sidebar navigation and browser back", async ({
  page,
}) => {
  await setup(page)
  const search = page.getByRole("searchbox", { name: "Search chats" })
  await search.fill("Fixture")
  await page.getByRole("button", { name: "Revoke access for ID 42" }).click()
  await navigateSection(page, "Model Providers")
  const providers = page.getByRole("link", { name: "Providers & models", exact: true })
  await expect(providers).toHaveAttribute("aria-current", "page")
  await page.goBack()
  await expect(page.getByRole("link", { name: "Chats", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  )
  await expect(search).toHaveValue("Fixture")
  await expect(accessRow(page, 42)).toContainText("Draft: Revoked")
  await page.goForward()
  await expect(providers).toHaveAttribute("aria-current", "page")
  await expect(page.getByText("1 unsaved change", { exact: true })).toBeVisible()
})

for (const link of [
  { id: 42, anchor: "chat-tools-options" },
  { id: -100, anchor: "model-selection" },
]) {
  test(`legacy #${link.anchor} opens access without changing approval`, async ({ page }) => {
    const writes: string[] = []
    page.on("request", (request) => {
      if (request.method() !== "GET") writes.push(request.url())
    })
    await setup(page, { path: `/?section=Chats&chat=${link.id}#${link.anchor}` })
    await expect(accessTable(page)).toBeVisible()
    await expect(page.getByRole("tablist")).toHaveCount(0)
    await expect(page.getByRole("checkbox", { name: /tool|inherit/i })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Review and save changes" })).toHaveCount(0)
    if (link.id === 42) {
      await expect(accessRow(page, 42)).toContainText("Fixture chat")
    } else {
      await expect(accessRow(page, -100)).toHaveCount(0)
      await page.reload()
      await expect(accessTable(page)).toBeVisible()
      await expect(accessRow(page, -100)).toHaveCount(0)
    }
    expect(writes).toEqual([])
  })
}

test("starts with an empty approval list and allows undoing a staged group approval", async ({
  page,
}) => {
  await setup(page, { initial: { privateUsers: [] } })
  await expect(page.getByText("No approved chats. Add a Telegram ID to get started.")).toBeVisible()
  await expect(accessTable(page).getByRole("rowheader")).toHaveCount(0)
  const input = page.getByRole("textbox", { name: "Telegram ID to approve" })
  await input.fill("-100")
  await input.press("Enter")
  await expect(page.getByRole("alertdialog")).toContainText("Group/channel access: approve -100")
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  const row = accessRow(page, -100)
  await expect(row).toContainText("Saved: Not approved")
  await expect(row).toContainText("Draft: Enabled")
  await row.getByRole("button", { name: "Pause ID -100" }).click()
  await expect(row).toContainText("Draft: Paused")
  await row.getByRole("button", { name: "Undo changes for ID -100" }).click()
  await expect(input).toBeFocused()
  await expect(row).toHaveCount(0)
  await expect(page.getByRole("region", { name: "Pending changes", exact: true })).toHaveCount(0)
})

test("reviews pause, resume and revocation together, clearing only the revoked chat’s pause", async ({
  page,
}) => {
  await setup(page, {
    initial: { privateUsers: [42, 43], groups: [-100, -101], pausedChatIds: [43, -100, -101] },
  })
  await page.getByRole("button", { name: "Pause ID 42", exact: true }).click()
  await page.getByRole("button", { name: "Resume ID 43", exact: true }).click()
  const row = accessRow(page, -100)
  await row.getByRole("button", { name: "Revoke access for ID -100" }).click()
  await expect(row).toContainText("Saved: Paused")
  await expect(row).toContainText("Draft: Revoked")
  await row.getByRole("button", { name: "Undo changes for ID -100" }).click()
  await expect(row.getByRole("button", { name: "Resume ID -100" })).toBeVisible()
  await row.getByRole("button", { name: "Revoke access for ID -100" }).click()
  await page.getByRole("button", { name: "Review and save changes" }).click()
  const review = page.getByRole("alertdialog")
  await expect(review).toContainText("Private-message access: pause 42")
  await expect(review).toContainText("Private-message access: resume 43")
  await expect(review).toContainText("Group/channel access: revoke -100")
  await expect(review).not.toContainText("resume -100")
  expect(await confirmSettings(page)).toEqual({
    revision: 1,
    policy: { ...policy, privateUsers: [42, 43], groups: [-101], pausedChatIds: [-101, 42] },
  })
  await expect(row).toHaveCount(0)
  await expect(accessRow(page, 42)).toContainText("Saved: Paused")
  await expect(accessRow(page, 43)).toContainText("Saved: Enabled")
  await expect(accessRow(page, -101)).toContainText("Saved: Paused")
  await expect(accessTable(page)).not.toContainText("Draft:")
})

test("applies chat policy changes without saving model-provider or MCP drafts", async ({
  page,
}) => {
  await setup(page)
  await navigate(page, "Model Providers")
  await chooseModel(page)
  await navigate(page, "MCP connections")
  await page.getByLabel("MCP server name", { exact: true }).fill("connection-draft")
  await navigate(page, "Chats")
  await page.getByRole("button", { name: "Revoke access for ID 42", exact: true }).click()
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  const request = page.waitForRequest(
    (request) => request.url().endsWith("/api/settings") && request.method() === "PUT",
  )
  await page.getByRole("button", { name: "Save changes", exact: true }).click()
  const saved = (await request).postDataJSON().policy
  expect(saved).toEqual({ ...policy, privateUsers: [] })
  await page.locator(".saved-settings-details > summary").click()
  await expect(page.getByText("Saved revision applied.", { exact: true })).toBeVisible()
  await expect(page.getByText("MCP: Unsaved configuration", { exact: true })).toBeVisible()
  await expect(
    page.getByText("Provider: Unsaved selection or authentication", { exact: true }),
  ).toBeVisible()
  await navigate(page, "Model Providers")
  await expect(page.getByRole("button", { name: /^Model: / })).toContainText("Other")
  await navigate(page, "MCP connections")
  await expect(page.getByLabel("MCP server name", { exact: true })).toHaveValue("connection-draft")
})

test("explains a selected MCP tool blocked by its server without granting permission", async ({
  page,
}) => {
  await setup(page, { initial: { tools: ["mcp_example_read"] } })
  await page.route("**/api/inventory", (route) =>
    route.fulfill({
      json: {
        ...inventory,
        mcp: [
          {
            name: "example",
            enabled: true,
            exposure: "codemode",
            connection: "not tested",
            tools: ["mcp_example_read"],
            env: {},
            headers: {},
          },
        ],
      },
    }),
  )
  await page.reload()
  await navigate(page, "Tool permissions")
  const row = page.locator(".permission-row:visible").filter({ hasText: "mcp_example_read" })
  await expect(row.getByRole("checkbox", { name: "Allow tool mcp_example_read" })).toBeChecked()
  await expect(row).toContainText("Server gate blocked")
  const server = page.getByRole("checkbox", { name: "Allow server example" })
  await expect(server).not.toBeChecked()
  await expect(page.getByRole("button", { name: "Review and save changes" })).toHaveCount(0)
  await server.check()
  await expect(row).toContainText("Allowed")
  await server.uncheck()
  await expect(row).toContainText("Server gate blocked")
  await expect(page.getByRole("button", { name: "Review and save changes" })).toHaveCount(0)
})

test("keeps structured chat and settings history in Audit, not in access management", async ({
  page,
}) => {
  await setup(page)
  const entries = [
    {
      id: 1,
      time: 1,
      actor: "42",
      operation: "chat.access.approve",
      revision: 1,
      outcome: "saved",
      target: "chat:42",
    },
    {
      id: 2,
      time: 1,
      actor: "42",
      operation: "settings.update",
      revision: 1,
      outcome: "saved",
      target: "settings",
    },
    {
      id: 3,
      time: 1,
      actor: "42",
      operation: "chat.access.approve",
      revision: 1,
      outcome: "saved",
      target: "chat:142",
    },
  ]
  await page.route("**/api/audit?*", (route) => route.fulfill({ json: entries }))
  await page.goto("/?section=Chats&chat=42")
  await expect(accessRow(page, 42)).toBeVisible()
  await expect(page.getByRole("tab", { name: "History" })).toHaveCount(0)
  await expect(page.getByRole("list", { name: "Configuration activity" })).toHaveCount(0)
  await navigate(page, "Audit")
  const activity = page.getByRole("list", { name: "Configuration activity" })
  await expect(activity.getByRole("listitem")).toHaveCount(3)
  await expect(activity.getByText("chat:42", { exact: true })).toBeVisible()
  await expect(activity.getByText("chat:142", { exact: true })).toBeVisible()
  await openDisclosure(page, "History scope and limits")
  await expect(page.getByText(/Filters cover all retained records/)).toBeVisible()
})

test("keeps search and keyboard actions usable across responsive navigation", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await setup(page)
  const search = page.getByRole("searchbox", { name: "Search chats" })
  await search.fill("Fixture")
  const row = accessRow(page, 42)
  await row.getByRole("button", { name: "Revoke access for ID 42" }).press("Enter")
  await expect(row.getByRole("button", { name: "Undo changes for ID 42" })).toBeFocused()
  await expect(page.getByText("1 unsaved change", { exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("mobile.png"), fullPage: true })
  await navigateSection(page, "Model Providers")
  await navigate(page, "Chats")
  await expect(search).toHaveValue("Fixture")
  await expect(row).toContainText("Draft: Revoked")
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
})

test("closes the bot model dropdown when browser navigation hides its section", async ({
  page,
}) => {
  await setup(page)
  await navigateSection(page, "Model Providers")
  await navigate(page, "Chats")
  await page.goBack()
  await botModel(page).click()
  await expect(page.getByRole("listbox")).toBeVisible()
  await page.goForward()
  await expect(page.getByRole("link", { name: "Chats", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  )
  await expect(page.getByRole("listbox")).toHaveCount(0)
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest("[hidden]")))).toBe(
    false,
  )
  await page.goBack()
  await expect(page.getByRole("listbox")).toHaveCount(0)
  await expect(botModel(page)).toBeVisible()
})

test("access undo leaves no pending changes when only ID order differs", async ({ page }) => {
  await setup(page, { initial: { privateUsers: [42, 43] } })
  let writes = 0
  page.on("request", (request) => {
    if (request.method() !== "GET") writes++
  })
  await page.getByRole("button", { name: "Revoke access for ID 42", exact: true }).click()
  await expect(page.getByText("1 unsaved change", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Undo changes for ID 42", exact: true }).click()
  await expect(
    page.getByRole("button", { name: "Review and save changes", exact: true }),
  ).toHaveCount(0)
  await expect(page.getByText(/\d+ unsaved changes?/)).toHaveCount(0)
  expect(
    await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }),
  ).toBe(false)
  expect(writes).toBe(0)
})

test("Reload refreshes current chat names and new chats while retaining provider and MCP drafts", async ({
  page,
}) => {
  await setup(page, { initial: { privateUsers: [42, 43] } })
  await expect(accessRow(page, 42)).toContainText("Fixture chat")
  let reads = 0
  await page.route("**/api/chats?*", (route) => {
    if (!new URL(route.request().url()).searchParams.has("id")) reads++
    return chatResponse(
      route,
      reads === 1
        ? [{ id: 42, name: "Original name", type: "private" }]
        : [
            { id: 42, name: "Updated name", type: "private" },
            { id: 43, name: "New chat", type: "private" },
          ],
    )
  })
  await page.reload()
  await expect(accessRow(page, 42)).toContainText("Original name")
  await expect(accessRow(page, 43)).toContainText("Unnamed chat")
  await navigate(page, "Model Providers")
  await chooseModel(page)
  await navigate(page, "MCP connections")
  await page.getByLabel("MCP server name", { exact: true }).fill("retained-draft")
  await page.getByText("Advanced server configuration JSON", { exact: true }).click()
  await page.getByLabel("Server configuration JSON").fill('{"enabled":false}')
  await page.getByRole("button", { name: "Refresh settings", exact: true }).click()
  await navigate(page, "Chats")
  await expect(accessRow(page, 42)).toContainText("Updated name")
  await expect(accessRow(page, 43)).toContainText("New chat")
  await expect(page.getByRole("navigation", { name: "Chat pages" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Refresh settings", exact: true })).toBeVisible()
  expect(reads).toBe(2)
  await navigate(page, "Model Providers")
  await expect(page.getByRole("button", { name: /^Model: / })).toContainText("Other")
  await navigate(page, "MCP connections")
  await expect(page.getByLabel("MCP server name", { exact: true })).toHaveValue("retained-draft")
  await expect(page.getByLabel("Server configuration JSON")).toHaveValue('{"enabled":false}')
})

test("Reload does not let an older chat response replace fresh metadata", async ({ page }) => {
  await setup(page)
  await expect(accessRow(page, 42)).toContainText("Fixture chat")
  let finish!: () => void
  const oldRequest = new Promise<void>((resolve) => {
    finish = resolve
  })
  let reads = 0
  let oldFulfilled!: () => void
  const oldHandlerDone = new Promise<void>((resolve) => {
    oldFulfilled = resolve
  })
  await page.route("**/api/chats?*", async (route) => {
    const current = ++reads
    if (current === 1) await oldRequest
    try {
      await route.fulfill({
        json: [{ id: 42, name: current === 1 ? "Old name" : "Fresh name", type: "private" }],
      })
    } finally {
      if (current === 1) oldFulfilled()
    }
  })
  await page.reload()
  await expect.poll(() => reads).toBe(1)
  await expect(accessRow(page, 42)).toContainText("Unnamed chat")
  await expect(page.getByRole("button", { name: "Refresh settings", exact: true })).toBeEnabled()
  const aborted = page.waitForEvent("requestfailed", (request) =>
    request.url().includes("/api/chats?"),
  )
  await page.getByRole("button", { name: "Refresh settings", exact: true }).click()
  await expect(accessRow(page, 42)).toContainText("Fresh name")
  await aborted
  finish()
  await oldHandlerDone
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
  await expect(accessRow(page, 42)).toContainText("Fresh name")
})

for (const trigger of ["initial load", "pagination", "retry"]) {
  test(`chat-list ${trigger} handles session expiry and clears sensitive drafts`, async ({
    page,
  }) => {
    await setup(page)
    await expect(accessRow(page, 42)).toContainText("Fixture chat")
    let expired = trigger === "initial load"
    const retry = page.getByRole("button", { name: "Retry chat metadata", exact: true })
    await page.route("**/api/chats?*", (route) => {
      const offset = new URL(route.request().url()).searchParams.get("offset")
      if (trigger === "pagination" && offset === "0")
        return route.fulfill({
          json: Array.from({ length: 100 }, (_, index) => ({
            id: index + 1,
            name: `Chat ${index + 1}`,
            type: "private",
          })),
        })
      if (expired) return route.fulfill({ status: 401, json: { error: "Sign in" } })
      if (trigger === "retry")
        return route.fulfill({ status: 500, json: { error: "Chat fetch failed" } })
      return route.fulfill({ json: [] })
    })
    await page.reload()
    if (trigger !== "initial load") {
      if (trigger === "retry") await expect(retry).toBeVisible()
      else await expect(accessRow(page, 42)).toContainText("Chat 42")
      await navigate(page, "Model Providers")
      await chooseModel(page)
      await navigate(page, "MCP connections")
      await page.getByLabel("MCP server name", { exact: true }).fill("expired-draft")
      await page.getByText("Secrets (optional)", { exact: true }).click()
      await page.getByLabel("Secret field name", { exact: true }).fill("TOKEN")
      await page.getByLabel("New secret value", { exact: true }).fill("masked-fixture-value")
      await page
        .getByRole("button", { name: "Set pending secret replacement", exact: true })
        .click()
      await expect(page.getByText("MCP: Unsaved configuration", { exact: true })).toBeVisible()
      expired = trigger === "pagination"
      await navigate(page, "Chats")
      if (trigger === "retry") {
        await expect(retry).toBeVisible()
        expired = true
        await retry.click()
      }
    }
    await expect(
      page.getByRole("button", { name: "Sign in with passkey", exact: true }),
    ).toBeVisible()
    await expect(page.getByRole("button", { name: "Account", exact: true })).toHaveCount(0)
    await expect(page.getByRole("alert")).toContainText(
      "Administrator session expired. Sign in again.",
    )
    expect(
      await page.evaluate(() => {
        const event = new Event("beforeunload", { cancelable: true })
        window.dispatchEvent(event)
        return event.defaultPrevented
      }),
    ).toBe(false)
  })
}

test("sign-out clears names from chat pages loaded in the previous session", async ({
  page,
  context,
}) => {
  await setup(page, { initial: { privateUsers: [42, 201] } })
  await expect(accessRow(page, 42)).toContainText("Fixture chat")
  let signIns = 0
  let finish!: () => void
  const nextPage = new Promise<void>((resolve) => {
    finish = resolve
  })
  await page.route("**/api/chats?*", async (route) => {
    if (signIns && new URL(route.request().url()).searchParams.get("offset") === "100")
      await nextPage
    return chatResponse(route, [
      ...Array.from({ length: 100 }, (_, index) => ({
        id: index + 1,
        name: `Session ${signIns} user ${index + 1}`,
        type: "private",
      })),
      {
        id: 201,
        name: signIns ? "Updated off-page name" : "Previous session name",
        type: "private",
      },
    ])
  })
  const client = await context.newCDPSession(page)
  await client.send("WebAuthn.enable")
  const { authenticatorId } = await client.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({
    type: "pkcs8",
    format: "der",
  })
  await client.send("WebAuthn.addCredential", {
    authenticatorId,
    credential: {
      credentialId: Buffer.from("cache-cleanup-credential").toString("base64"),
      isResidentCredential: true,
      rpId: "localhost",
      privateKey: key.toString("base64"),
      userHandle: Buffer.from("42").toString("base64"),
      signCount: 0,
    },
  })
  await page.route("**/auth/passkey/**", async (route) => {
    if (route.request().url().endsWith("options")) {
      await route.fulfill({
        json: {
          challenge: Buffer.from("cache-cleanup-challenge").toString("base64url"),
          rpId: "localhost",
          userVerification: "required",
        },
      })
    } else {
      expect(route.request().postDataJSON().response.response.signature).toBeTruthy()
      signIns++
      await route.fulfill({ json: { csrf: "browser-fixture", actor: "42" } })
    }
  })
  const localUrl = new URL(page.url())
  localUrl.hostname = "localhost"
  await page.goto(localUrl.href)
  const offPage = accessRow(page, 201)
  await expect(offPage).toContainText("Previous session name")
  await page.getByRole("button", { name: "Account", exact: true }).click()
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click()
  await page.getByRole("button", { name: "Sign in with passkey", exact: true }).click()
  await expect(offPage).toContainText("Unnamed chat")
  await expect(offPage.locator("code")).toHaveText("201")
  await expect(accessTable(page)).not.toContainText("Previous session name")
  finish()
  await expect(accessRow(page, 42)).toContainText("Session 1 user 42")
  await expect(offPage).toContainText("Updated off-page name")
  expect(signIns).toBe(1)
})

test("policy-only discard preserves unfinished access input", async ({ page }) => {
  await setup(page)
  await navigate(page, "Access")
  await page.getByLabel("Telegram ID to approve", { exact: true }).fill("43")
  await page.getByRole("button", { name: "Revoke access for ID 42", exact: true }).click()
  await expect(
    page.getByRole("button", { name: "Review and save changes", exact: true }),
  ).toBeDisabled()
  page.once("dialog", (dialog) => dialog.accept())
  await page.getByRole("button", { name: "Discard settings changes", exact: true }).click()
  await expect(
    page.getByRole("button", { name: "Revoke access for ID 42", exact: true }),
  ).toBeVisible()
  await expect(page.getByLabel("Telegram ID to approve", { exact: true })).toHaveValue("43")
  await expect(page.locator("#save-status")).toContainText("Chat access — Telegram ID to approve")
  await navigateSection(page, "Model Providers")
  await navigate(page, "Access")
  await expect(page.getByLabel("Telegram ID to approve", { exact: true })).toHaveValue("43")
})
