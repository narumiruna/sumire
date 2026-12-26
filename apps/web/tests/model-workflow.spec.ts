import { policySchema, validateReferences } from "@narumitw/sumire-policy"
import { expect, type Page, test } from "@playwright/test"
import { basePolicy, inventory, navigate, reviewPolicyRecovery } from "./admin-fixture.js"

async function fixture(page: Page, options: { oauth?: boolean; configured?: boolean } = {}) {
  const state = {
    policy: structuredClone(basePolicy),
    inventory: structuredClone(inventory),
    revision: 1,
    applied: 1,
    status: "applied",
    conflict: false,
    failApply: false,
    failCredential: false,
    expired: false,
    login: "pending",
    writes: [] as { path: string; body: Record<string, unknown> }[],
  }
  const snapshot = () => ({
    policy: state.policy,
    revision: state.revision,
    applied: state.applied,
    status: state.status,
    epoch: state.revision,
  })
  const provider = state.inventory.providers[0]
  if (!provider) throw new Error("Missing fixture provider")
  provider.configured = options.configured ?? false
  provider.oauth = options.oauth ?? false
  for (const model of provider.models) model.thinking = ["off", "high"]
  await page.route("**/api/**", async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname.slice(5)
    if (state.expired) return route.fulfill({ status: 401, json: { error: "Session expired" } })
    if (req.method() !== "GET") {
      const body = req.postDataJSON()
      state.writes.push({ path, body })
      if (state.conflict)
        return route.fulfill({ status: 409, json: { error: "Revision conflict" } })
      if (path === "settings") {
        try {
          validateReferences(policySchema.parse(body.policy))
        } catch (error) {
          return route.fulfill({ status: 400, json: { error: (error as Error).message } })
        }
        state.policy = body.policy
        state.revision++
        state.status = state.failApply ? "failed" : "applied"
        if (!state.failApply) state.applied = state.revision
        return route.fulfill({ json: snapshot() })
      }
      if (path.endsWith("/credential")) {
        if (state.failCredential)
          return route.fulfill({ status: 400, json: { error: "Credential was not saved" } })
        provider.configured = true
        state.applied = ++state.revision
      } else if (path.endsWith("/oauth")) return route.fulfill({ json: { id: "fixture-login" } })
      else if (path === "oauth/fixture-login" && body.cancel) state.login = "cancelled"
      else if (path.endsWith("/test"))
        return route.fulfill({ json: { configured: provider.configured } })
      return route.fulfill({ json: {} })
    }
    if (path === "oauth/fixture-login") {
      if (state.login === "completed" && !provider.configured) {
        provider.configured = true
        state.applied = ++state.revision
      }
      return route.fulfill({ json: { status: state.login } })
    }
    const chat = { id: 42, name: "Fixture chat", type: "private" }
    const data: Record<string, unknown> = {
      session: { actor: "42", csrf: "fixture" },
      settings: snapshot(),
      inventory: state.inventory,
      chats: [chat],
      audit: [],
      imports: [],
    }
    return route.fulfill({ json: data[path] ?? {} })
  })
  await page.goto("/?section=Model+Providers")
  return state
}

// Provider list/detail entry is explicit. Viewing or choosing a provider performs no write.
async function enterProviderDetail(page: Page, provider = "fixture") {
  await page.getByRole("button", { name: `Manage provider ${provider}`, exact: true }).click()
  await expect(page.getByRole("heading", { name: "Connection", exact: true })).toBeVisible()
}
async function openAuthentication(page: Page) {
  const summary = page.locator("#provider-authentication")
  if (!(await summary.locator("..").evaluate((element) => (element as HTMLDetailsElement).open)))
    await summary.click()
}
async function chooseOther(page: Page) {
  await page.getByRole("button", { name: /^Model: / }).click()
  await page.getByRole("option", { name: /Other/ }).click()
  await expect(page.getByRole("button", { name: "Model: Other", exact: true })).toBeVisible()
  await expect(page.getByRole("listbox", { name: "Model results", exact: true })).toHaveCount(0)
}
async function allowOther(page: Page) {
  const add = page.getByRole("button", { name: "Add to allowed models", exact: true })
  await add.click()
  await expect(add).toBeDisabled()
  await expect(
    page.getByRole("status").filter({ hasText: "Added fixture/other to the draft" }),
  ).toBeVisible()
}
async function stageOther(page: Page) {
  await page.getByRole("button", { name: "Edit bot model", exact: true }).click()
  const model = page.getByRole("combobox", { name: "Bot model", exact: true })
  await expect(model).toBeFocused()
  await expect(model).toHaveText("Test")
  await model.click()
  await page.getByRole("option", { name: "Other", exact: true }).click()
  await page.getByRole("combobox", { name: "Thinking level", exact: true }).click()
  await page.getByRole("option", { name: "high", exact: true }).click()
}
async function review(page: Page) {
  await page.getByRole("button", { name: "Review and save changes", exact: true }).click()
  return page.getByRole("alertdialog", { name: "Save settings changes?", exact: true })
}
async function saveReview(page: Page) {
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Save changes", exact: true })
    .click()
  await expect(page.locator("#save-status")).toContainText("Settings saved and applied.")
}

test("provider list shows configured/referenced entries and Add opens supported setup without writes", async ({
  page,
}) => {
  const state = await fixture(page)
  state.inventory.providers.push({
    id: "catalog",
    name: "Catalog only",
    configured: false,
    apiKey: true,
    oauth: false,
    models: [],
  })
  await page.getByRole("button", { name: "Refresh settings", exact: true }).click()
  await expect(
    page.getByRole("button", { name: "Manage provider fixture", exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Manage provider catalog", exact: true }),
  ).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Model: / })).toHaveCount(0)
  await expect(page.getByRole("list", { name: "Model setup steps" })).toHaveCount(0)
  const before = structuredClone(state.policy)
  await page.getByRole("button", { name: "Add provider", exact: true }).click()
  await page.getByRole("textbox", { name: "Search providers", exact: true }).fill("Catalog")
  await page.getByRole("button", { name: "Set up provider catalog", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Connection", exact: true })).toBeVisible()
  await expect(page.getByText("Missing credential", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Choose model use", exact: true })).toHaveCount(0)
  expect(state.policy).toEqual(before)
  expect(state.writes).toEqual([])
})

test("provider search separates catalog matches and opens setup without changing the bot model", async ({
  page,
}) => {
  const state = await fixture(page)
  const before = structuredClone(state.policy)
  state.inventory.providers.push({
    id: "lumen",
    name: "Fixture Cloud",
    configured: false,
    apiKey: true,
    oauth: false,
    models: [{ id: "cloud", name: "Cloud", thinking: ["off"], reasoning: false, image: false }],
  })
  await page.getByRole("button", { name: "Refresh settings", exact: true }).click()
  const search = page.getByRole("textbox", { name: "Search providers", exact: true })
  const catalog = page.getByRole("region", { name: "Available to add", exact: true })
  const setup = catalog.getByRole("button", { name: "Set up provider lumen", exact: true })
  const manage = page.getByRole("button", { name: "Manage provider fixture", exact: true })
  await search.fill("  ")
  await expect(catalog).toHaveCount(0)
  await search.fill("Fixture")
  await expect(page.getByRole("heading", { name: "Managed providers", exact: true })).toBeVisible()
  await expect(manage).toBeVisible()
  await expect(setup).toBeVisible()
  await expect(catalog.getByRole("button")).toHaveCount(1)
  const filters = page.getByRole("group", { name: "Provider status" })
  await filters.getByRole("button", { name: "Configured", exact: true }).click()
  await expect(manage).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Set up provider fixture" })).toHaveCount(0)
  await filters.getByRole("button", { name: "All", exact: true }).click()
  await search.fill(" LUMEN ")
  await expect(manage).toHaveCount(0)
  await expect(page.getByText(/No providers match/)).toHaveCount(0)
  await setup.press("Enter")
  await expect(page.getByRole("heading", { name: "Fixture Cloud", exact: true })).toBeFocused()
  await expect(page.getByRole("button", { name: "Model: Choose model", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Back to providers", exact: true }).click()
  await expect(search).toHaveValue(" LUMEN ")
  await expect(page.getByRole("combobox", { name: "Bot model", exact: true })).toHaveText("Test")
  await expect(page.getByRole("region", { name: "Pending changes", exact: true })).toHaveCount(0)
  expect(state.policy).toEqual(before)
  expect(state.writes).toEqual([])
})

test("endpoint draft survives list/detail navigation and provider switching requires explicit discard", async ({
  page,
}) => {
  const state = await fixture(page)
  state.inventory.providers.push({
    id: "catalog",
    name: "Catalog only",
    configured: false,
    apiKey: true,
    oauth: false,
    models: [],
  })
  await page.getByRole("button", { name: "Refresh settings", exact: true }).click()
  await enterProviderDetail(page)
  await page
    .locator("summary")
    .filter({ hasText: /^Custom endpoint$/ })
    .click()
  await page.getByLabel("Provider ID", { exact: true }).fill("draft-endpoint")
  await page.getByRole("button", { name: "Back to providers", exact: true }).click()
  await page
    .getByRole("button", {
      name: "Continue editing: Providers & models — Custom endpoint",
      exact: true,
    })
    .click()
  await expect(page.getByLabel("Provider ID", { exact: true })).toBeFocused()
  await expect(page.getByLabel("Provider ID", { exact: true })).toHaveValue("draft-endpoint")
  await page.getByRole("button", { name: "Back to providers", exact: true }).click()
  await page.getByRole("button", { name: "Add provider", exact: true }).click()
  page.once("dialog", (dialog) => dialog.dismiss())
  await page.getByRole("button", { name: "Set up provider catalog", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Add provider", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Back to providers", exact: true }).click()
  await enterProviderDetail(page)
  await expect(page.getByLabel("Provider ID", { exact: true })).toHaveValue("draft-endpoint")
  await page.getByRole("button", { name: "Back to providers", exact: true }).click()
  await page.getByRole("button", { name: "Add provider", exact: true }).click()
  page.once("dialog", (dialog) => dialog.accept())
  await page.getByRole("button", { name: "Set up provider catalog", exact: true }).click()
  await expect(page.getByLabel("Provider ID", { exact: true })).toHaveValue("")
  expect(state.writes).toEqual([])
})

test("model removal shows the bot-wide impact, resets thinking and never selects a replacement", async ({
  page,
}) => {
  const state = await fixture(page, { configured: true })
  state.policy.models.push("fixture/other")
  state.policy.thinking = "high"
  state.policy.pausedChatIds = [-101]
  const before = structuredClone(state.policy)
  await page.getByRole("button", { name: "Refresh settings", exact: true }).click()
  const availability = page.locator("#model-availability")
  const model = availability.getByRole("checkbox", { name: "fixture/test", exact: true })
  const preview = availability.getByRole("region", { name: "Model removal impact", exact: true })
  const selected = page.getByRole("combobox", { name: "Bot model", exact: true })
  const thinking = page.getByRole("combobox", { name: "Thinking level", exact: true })
  await expect(model).toBeChecked()
  await expect(thinking).toHaveText("high")
  await expect(preview).toHaveCount(0)
  await model.uncheck()
  await expect(preview).toContainText("Bot model: fixture/test → Not configured")
  await expect(preview).toContainText("Thinking level: high → off")
  await expect(preview).toContainText("Restoring an allowed model does not restore")
  await expect(selected).toHaveText("Not configured")
  await expect(thinking).toHaveText("off")
  await expect(thinking).toBeDisabled()
  expect(state.writes).toEqual([])
  expect(state.policy).toEqual(before)
  const dialog = await review(page)
  const impact = dialog.getByRole("region", { name: "Model removal impact", exact: true })
  await expect(impact).toContainText("No longer allowed: fixture/test")
  await expect(impact).toContainText("Bot model: fixture/test → Not configured")
  await expect(impact).toContainText("Restoring an allowed model does not restore")
  await expect(impact).toContainText(
    "All active chats, GitHub replies and issue analysis use the bot model",
  )
  await expect(impact).toContainText("Running jobs and pending replies were not checked")
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
  await enterProviderDetail(page)
  await page.getByRole("button", { name: "Back to providers", exact: true }).click()
  await model.check()
  await expect(selected).toHaveText("Not configured")
  const restoredReview = await review(page)
  await expect(
    restoredReview.getByRole("region", { name: "Model removal impact", exact: true }),
  ).toContainText("Restoring an allowed model does not restore")
  await restoredReview.getByRole("button", { name: "Cancel", exact: true }).click()
  page.once("dialog", (dialog) => dialog.accept())
  await page.getByRole("button", { name: "Discard settings changes", exact: true }).click()
  await expect(model).toBeChecked()
  await expect(selected).toHaveText("Test")
  await expect(thinking).toHaveText("high")
  expect(state.policy).toEqual(before)
  await model.uncheck()
  await review(page)
  await saveReview(page)
  expect(state.policy).toEqual({
    ...before,
    models: ["fixture/other"],
    model: null,
    thinking: "off",
  })
  expect(state.writes.map((write) => write.path)).toEqual(["settings"])
})

test("authentication check reports local credential availability without granting models or remote verification", async ({
  page,
}) => {
  const state = await fixture(page, { configured: true })
  await enterProviderDetail(page)
  await openAuthentication(page)
  const before = structuredClone(state.policy)
  await page.getByRole("button", { name: "Check authentication", exact: true }).click()
  await expect(
    page.getByText(
      "Credentials are configured locally. Remote acceptance was not checked; no model output was generated.",
      { exact: true },
    ),
  ).toBeVisible()
  expect(state.policy).toEqual(before)
  expect(state.writes.map((entry) => entry.path)).toEqual(["providers/fixture/test"])
})

test("credentials save separately; one review saves the allowed list, bot model and thinking", async ({
  page,
}) => {
  const state = await fixture(page)
  await enterProviderDetail(page)
  await chooseOther(page)
  await page.getByRole("button", { name: "Configure authentication", exact: true }).click()
  await page.getByLabel("API key", { exact: true }).fill("fixture-secret-not-real")
  await page.getByRole("button", { name: "Save API key", exact: true }).click()
  await expect(page.getByRole("button", { name: "Model: Other", exact: true })).toBeVisible()
  expect(state.writes.map((write) => write.path)).toEqual(["providers/fixture/credential"])
  expect(state.policy.models).toEqual(["fixture/test"])
  const before = structuredClone(state.policy)
  await allowOther(page)
  expect(state.policy).toEqual(before)
  await stageOther(page)
  const dialog = await review(page)
  await expect(dialog).toContainText("fixture/other")
  await expect(dialog).toContainText("Thinking level: off → high")
  await expect(dialog).not.toContainText("fixture-secret-not-real")
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
  expect(state.policy).toEqual(before)
  expect(state.writes).toHaveLength(1)
  await review(page)
  await saveReview(page)
  expect(state.policy).toEqual({
    ...before,
    models: ["fixture/test", "fixture/other"],
    model: "fixture/other",
    thinking: "high",
  })
  expect(state.writes.map((write) => write.path)).toEqual([
    "providers/fixture/credential",
    "settings",
  ])
  expect(page.url()).not.toContain("fixture-secret-not-real")
})

test("provider repair opens the selected model and clearing it leaves credentials and allowed models intact", async ({
  page,
}) => {
  const state = await fixture(page, { configured: true })
  state.policy.models.push("fixture/other")
  state.policy.model = "fixture/other"
  state.policy.thinking = "high"
  const before = structuredClone(state.policy)
  await page.getByRole("button", { name: "Refresh settings", exact: true }).click()
  await page.getByRole("button", { name: "Configure provider", exact: true }).click()
  await expect(page.locator("#provider-authentication")).toBeFocused()
  await expect(page.getByRole("button", { name: "Model: Other", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: /Back to chat|Choose model use/ })).toHaveCount(0)
  await page.getByRole("button", { name: "Edit bot model", exact: true }).click()
  const clear = page.getByRole("button", { name: "Clear bot model", exact: true })
  await clear.click()
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(page.getByRole("combobox", { name: "Bot model", exact: true })).toHaveText("Other")
  await clear.click()
  await page.getByRole("button", { name: "Clear model in draft", exact: true }).click()
  await expect(page.getByRole("combobox", { name: "Bot model", exact: true })).toHaveText(
    "Not configured",
  )
  await expect(page.getByRole("combobox", { name: "Thinking level", exact: true })).toHaveText(
    "off",
  )
  expect(state.writes).toEqual([])
  await review(page)
  await saveReview(page)
  expect(state.policy).toEqual({ ...before, model: null, thinking: "off" })
  expect(state.inventory.providers[0]?.configured).toBe(true)
  expect(state.writes.map((write) => write.path)).toEqual(["settings"])
})

test("OAuth completion retains model preview; availability still does not choose model use", async ({
  page,
}) => {
  const state = await fixture(page, { oauth: true })
  await enterProviderDetail(page)
  await chooseOther(page)
  await page.getByRole("button", { name: "Configure authentication", exact: true }).click()
  await page.getByRole("button", { name: "Sign in with account", exact: true }).click()
  await expect(
    page.getByRole("button", { name: "Cancel provider login", exact: true }),
  ).toBeVisible()
  state.login = "completed"
  await expect(page.getByRole("dialog", { name: "Connect Fixture", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Model: Other", exact: true })).toBeVisible()
  await allowOther(page)
  expect(state.writes.map((write) => write.path)).toEqual(["providers/fixture/oauth"])
  await review(page)
  await saveReview(page)
  expect(state.policy.model).toBe("fixture/test")
  expect(state.policy.models).toEqual(["fixture/test", "fixture/other"])
  expect(state.writes.map((write) => write.path)).toEqual(["providers/fixture/oauth", "settings"])
})

test("conflicts retain inline model drafts and failed application is not failed persistence", async ({
  page,
}) => {
  const state = await fixture(page, { configured: true })
  await enterProviderDetail(page)
  await chooseOther(page)
  await allowOther(page)
  await stageOther(page)
  await review(page)
  state.conflict = true
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Save changes", exact: true })
    .click()
  await expect(page.getByRole("alert")).toContainText("Revision conflict")
  await expect(
    page.getByRole("button", { name: "Review and save changes", exact: true }),
  ).toBeVisible()
  expect(state.policy.model).toBe("fixture/test")
  expect(state.policy.models).toEqual(["fixture/test"])
  state.conflict = false
  state.failApply = true
  await reviewPolicyRecovery(page)
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Save changes", exact: true })
    .click()
  await expect(page.locator("#save-status")).toContainText("Saved, but application failed")
  expect(state.policy.model).toBe("fixture/other")
  expect(state.policy.models).toEqual(["fixture/test", "fixture/other"])
  expect(state.policy.thinking).toBe("high")
})

test("credential failure retains input for retry; cancellation and expiry clear sensitive inputs", async ({
  page,
}) => {
  const state = await fixture(page)
  await enterProviderDetail(page)
  await chooseOther(page)
  await page.getByRole("button", { name: "Configure authentication", exact: true }).click()
  const key = page.getByLabel("API key", { exact: true })
  await key.fill("fixture-secret-not-real")
  state.failCredential = true
  await page.getByRole("button", { name: "Save API key", exact: true }).click()
  await expect(key).toHaveValue("fixture-secret-not-real")
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click()
  await page.getByRole("button", { name: "Configure authentication", exact: true }).click()
  await expect(key).toHaveValue("")
  await key.fill("fixture-secret-not-real")
  state.expired = true
  await page.getByRole("button", { name: "Save API key", exact: true }).click()
  await expect(
    page.getByRole("button", { name: "Sign in with passkey", exact: true }),
  ).toBeVisible()
  await expect(key).toHaveCount(0)
  expect(page.url()).not.toContain("fixture-secret-not-real")
  expect(
    await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })),
  ).not.toContain("fixture-secret-not-real")
})

test("OAuth cancellation and history retain preview without extra policy writes", async ({
  page,
}) => {
  const state = await fixture(page, { oauth: true })
  await enterProviderDetail(page)
  await chooseOther(page)
  await navigate(page, "Tool permissions")
  await page.goBack()
  await expect(page.getByRole("button", { name: "Model: Other", exact: true })).toBeVisible()
  await openAuthentication(page)
  await page.getByRole("button", { name: "Configure authentication", exact: true }).click()
  await page.getByRole("button", { name: "Sign in with account", exact: true }).click()
  await page.getByRole("button", { name: "Cancel provider login", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "Connect Fixture", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Model: Other", exact: true })).toBeVisible()
  expect(state.writes.map((entry) => entry.path)).toEqual([
    "providers/fixture/oauth",
    "oauth/fixture-login",
  ])
  expect(state.inventory.providers[0]?.configured).toBe(false)
})

test("first setup on a narrow screen works by keyboard and does not infer a model from credentials", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  const state = await fixture(page, { configured: true })
  state.policy.models = []
  state.policy.model = null
  await page.getByRole("button", { name: "Refresh settings", exact: true }).click()
  const bot = page.getByRole("combobox", { name: "Bot model", exact: true })
  await expect(bot).toHaveText("Not configured")
  await expect(bot).toBeDisabled()
  await enterProviderDetail(page)
  await page.getByRole("button", { name: "Model: Choose model", exact: true }).press("Enter")
  await page.getByRole("combobox", { name: "Search model", exact: true }).fill("Other")
  await page.keyboard.press("Enter")
  await allowOther(page)
  await page.getByRole("button", { name: "Edit bot model", exact: true }).press("Enter")
  await expect(bot).toBeFocused()
  await expect(bot).toHaveText("Not configured")
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await bot.press("Enter")
  await page.keyboard.press("End")
  await page.keyboard.press("Enter")
  await expect(bot).toHaveText("Other")
  expect(state.writes).toEqual([])
  await review(page)
  await saveReview(page)
  expect(state.policy.model).toBe("fixture/other")
  expect(state.policy.models).toEqual(["fixture/other"])
})

test("missing catalog and unsupported thinking prevent additions without erasing saved references", async ({
  page,
}) => {
  const state = await fixture(page)
  const models = state.inventory.providers[0]?.models
  if (!models) throw new Error("Missing fixture models")
  for (const model of models) model.thinking = []
  await page.getByRole("button", { name: "Refresh settings", exact: true }).click()
  await expect(page.getByRole("combobox", { name: "Bot model", exact: true })).toHaveText(
    "fixture/test (unavailable)",
  )
  await enterProviderDetail(page)
  await chooseOther(page)
  const add = page.getByRole("button", { name: "Add to allowed models", exact: true })
  await expect(add).toBeDisabled()
  await expect(
    page.getByText("This model has no supported thinking levels. Choose another model.", {
      exact: true,
    }),
  ).toBeVisible()
  await page.getByRole("button", { name: "Use saved selection", exact: true }).click()
  models.splice(0)
  await page.getByRole("button", { name: "Refresh settings", exact: true }).click()
  await expect(
    page.getByText(
      "The selected model is no longer in the catalog. Choose another model before saving.",
      { exact: true },
    ),
  ).toBeVisible()
  state.inventory.providers = []
  await page.getByRole("button", { name: "Refresh settings", exact: true }).click()
  await expect(
    page.getByRole("heading", { name: "Usage policy references", exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText("Bot model: fixture/test. Allowed models from this provider: 1.", {
      exact: true,
    }),
  ).toBeVisible()
  await expect(add).toHaveCount(0)
  expect(state.policy.model).toBe("fixture/test")
  expect(state.writes).toEqual([])
})

test("bot model review includes unrelated tool drafts and preserves chat access", async ({
  page,
}) => {
  const state = await fixture(page, { configured: true })
  await enterProviderDetail(page)
  await chooseOther(page)
  await allowOther(page)
  await navigate(page, "Tool permissions")
  await page.getByRole("checkbox", { name: "Allow tool read_url_content", exact: true }).uncheck()
  await navigate(page, "Model providers")
  await stageOther(page)
  const dialog = await review(page)
  await expect(dialog).toContainText("fixture/other")
  await expect(dialog).not.toContainText("Shared defaults")
  expect(state.policy.tools).toEqual(["read_url_content"])
  await saveReview(page)
  expect(state.policy).toEqual({
    ...basePolicy,
    tools: [],
    models: ["fixture/test", "fixture/other"],
    model: "fixture/other",
    thinking: "high",
  })
  expect(state.writes).toHaveLength(1)
})
