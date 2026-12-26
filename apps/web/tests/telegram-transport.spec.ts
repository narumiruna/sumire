import type { TelegramTransportStatus } from "@narumitw/sumire-contracts"
import { expect, type Page, test } from "@playwright/test"
import { adminFixture, navigate } from "./admin-fixture.js"

const path = "**/api/telegram/transport"
const polling: TelegramTransportStatus = {
  mode: "polling",
  active: "polling",
  webhookUrl: "https://example.org/telegram/webhook",
  switching: false,
}
const webhook: TelegramTransportStatus = { ...polling, mode: "webhook", active: "webhook" }

function controls(page: Page) {
  const form = page.getByRole("form", { name: "Delivery mode" })
  return {
    polling: form.getByRole("radio", { name: "Polling" }),
    webhook: form.getByRole("radio", { name: "Webhook" }),
    apply: form.getByRole("button", { name: "Apply mode" }),
    reload: form.getByRole("button", { name: "Reload status" }),
    status: form.getByRole("status"),
    error: form.getByRole("alert"),
  }
}

test("Telegram switches only on Apply and keeps policy drafts and audit history independent", async ({
  page,
}) => {
  const requests = await adminFixture(page)
  const ui = controls(page)
  const writes: unknown[] = []
  let current = polling
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(path, async (route) => {
    const request = route.request()
    if (request.method() === "GET") return route.fulfill({ json: current })
    expect(request.method()).toBe("PUT")
    expect(request.headers()["x-csrf-token"]).toBe("fixture")
    writes.push(request.postDataJSON())
    await gate
    await route.fulfill({ json: webhook })
  })
  await navigate(page, "Audit")
  await expect(page.locator(".audit-workspace")).toBeVisible()
  await navigate(page, "Chats")
  await page.getByRole("button", { name: "Pause ID 42", exact: true }).click()
  expect(requests).not.toContain("GET /api/telegram/transport")
  await navigate(page, "Telegram")
  await expect(page).toHaveURL(/section=Telegram/)
  await expect(ui.polling).toBeChecked()
  await expect(ui.apply).toBeDisabled()
  await expect(ui.webhook).toHaveAccessibleDescription(/publicly reachable: https:\/\/example.org/)
  await ui.polling.press("ArrowDown")
  await expect(ui.webhook).toBeChecked()
  await expect(
    ui.status.getByText("Saved: Polling · Active: Polling", { exact: true }),
  ).toBeVisible()
  await expect(ui.status.getByText("Pending: Webhook", { exact: true })).toBeVisible()
  current = { ...polling, active: null }
  await ui.reload.click()
  await expect(ui.status).toContainText("Saved: Polling · Active: Not running")
  await expect(ui.status).toContainText("Pending: Webhook")
  await expect(ui.webhook).toBeChecked()
  await expect(ui.apply).toBeEnabled()
  expect(writes).toEqual([])
  await ui.apply.click()
  await expect(ui.status).toHaveText("Applying mode…")
  await expect(ui.apply).toBeDisabled()
  await expect(ui.polling).toBeDisabled()
  await expect(ui.reload).toBeDisabled()
  release()
  await expect(ui.status).toHaveText("Saved: Webhook · Active: Webhook")
  await expect(ui.apply).toBeDisabled()
  expect(writes).toEqual([{ mode: "webhook", expectedMode: "polling" }])
  await page.route("**/api/audit?*", (route) =>
    route.fulfill({
      json: [
        {
          id: 1,
          time: 1,
          actor: "42",
          revision: 1,
          operation: "telegram.transport.change",
          outcome: "saved",
          target: "webhook",
        },
      ],
    }),
  )
  await navigate(page, "Audit")
  await expect(page.locator(".activity-record")).toContainText("Telegram mode change")
  await navigate(page, "Chats")
  await expect(page.getByRole("button", { name: "Undo changes for ID 42" })).toBeVisible()
  expect(requests.every((request) => request.startsWith("GET "))).toBe(true)
})

test("reload follows remote changes once a pending choice is saved or reverted", async ({
  page,
}) => {
  await adminFixture(page)
  const ui = controls(page)
  let current = polling
  await page.route(path, (route) => {
    expect(route.request().method()).toBe("GET")
    return route.fulfill({ json: current })
  })
  await navigate(page, "Telegram")
  await ui.webhook.check()
  current = webhook
  await ui.reload.click()
  await expect(ui.status).toHaveText("Saved: Webhook · Active: Webhook")
  await expect(ui.apply).toBeDisabled()
  current = polling
  await ui.reload.click()
  await expect(ui.polling).toBeChecked()
  await ui.webhook.check()
  await ui.polling.check()
  await expect(ui.status).toHaveText("Saved: Polling · Active: Polling")
  current = webhook
  await ui.reload.click()
  await expect(ui.webhook).toBeChecked()
  await expect(ui.apply).toBeDisabled()
})

test("an unavailable webhook never blocks a return to polling", async ({ page }) => {
  await adminFixture(page)
  const ui = controls(page)
  await page.route(path, (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { ...webhook, active: null, webhookUrl: null } })
    expect(route.request().postDataJSON()).toEqual({ mode: "polling", expectedMode: "webhook" })
    return route.fulfill({ json: { ...polling, webhookUrl: null } })
  })
  await navigate(page, "Telegram")
  await expect(ui.webhook).toBeChecked()
  await expect(ui.webhook).toBeDisabled()
  await expect(ui.webhook).toHaveAccessibleDescription(/HTTPS SUMIRE_ORIGIN.*port/)
  await expect(ui.apply).toBeDisabled()
  await ui.polling.check()
  await ui.apply.click()
  await expect(ui.status).toHaveText("Saved: Polling · Active: Polling")
})

for (const [code, message, current] of [
  [400, "SUMIRE_ORIGIN", { ...polling, webhookUrl: null }],
  [409, "The mode changed", { ...webhook, switching: true }],
  [502, "The mode switch failed", { ...polling, active: null }],
] as const) {
  test(`HTTP ${code} reloads current status without repeating a PUT or showing server errors`, async ({
    page,
  }) => {
    await adminFixture(page)
    const ui = controls(page)
    const methods: string[] = []
    await page.route(path, (route) => {
      methods.push(route.request().method())
      return route.request().method() === "GET"
        ? route.fulfill({ json: methods.length === 1 ? polling : current })
        : route.fulfill({ status: code, json: { error: "sensitive error" } })
    })
    await navigate(page, "Telegram")
    await ui.webhook.check()
    await ui.apply.click()
    await expect(ui.error).toContainText(message)
    await expect(ui.reload).toBeEnabled()
    await expect(page.locator("body")).not.toContainText("sensitive error")
    expect(methods).toEqual(["GET", "PUT", "GET"])
    if (code === 400) await expect(ui.webhook).toBeDisabled()
    if (code === 409) {
      await expect(ui.webhook).toBeChecked()
      await expect(ui.polling).toBeDisabled()
      await expect(ui.apply).toBeDisabled()
      await expect(ui.status).toContainText("switch is in progress")
      await page.route(path, (route) => route.fulfill({ json: webhook }))
      await ui.reload.click()
      await expect(ui.polling).toBeEnabled()
    }
    if (code === 502) {
      await expect(ui.status).toHaveText("Saved: Polling · Active: Not running")
      await expect(ui.polling).toBeChecked()
      await page.route(path, (route) => {
        expect(route.request().postDataJSON()).toEqual({ mode: "polling", expectedMode: "polling" })
        return route.fulfill({ json: polling })
      })
      await ui.apply.click()
      await expect(ui.status).toHaveText("Saved: Polling · Active: Polling")
      await expect(ui.error).toHaveCount(0)
    }
  })
}

test("retries a failed read and expires an unauthorized session", async ({ page }) => {
  await adminFixture(page)
  const ui = controls(page)
  await page.route(path, (route) => route.fulfill({ status: 500, json: { error: "private" } }))
  await navigate(page, "Telegram")
  await expect(ui.error).toContainText("Could not load the Telegram status")
  await expect(ui.error).not.toContainText("private")
  await expect(ui.apply).toHaveCount(0)
  await page.route(path, (route) => route.fulfill({ json: polling }))
  await page.getByRole("button", { name: "Retry", exact: true }).click()
  await expect(ui.polling).toBeChecked()
  await page.route(path, (route) =>
    route.fulfill({ status: 401, json: { error: "sensitive error" } }),
  )
  await ui.reload.click()
  await expect(page.getByRole("button", { name: "Sign in with passkey" })).toBeVisible()
  await expect(page.locator("body")).not.toContainText("sensitive error")
})

for (const [locale, label, pending] of [
  ["zh-TW", "套用模式", "尚未套用：Webhook"],
  ["ja", "モードを適用", "未適用：Webhook"],
] as const) {
  test(`a long webhook URL wraps on a narrow screen in ${locale}`, async ({ page }) => {
    await adminFixture(page)
    await page.setViewportSize({ width: 320, height: 844 })
    await page.evaluate((language) => localStorage.setItem("sumire.admin.locale", language), locale)
    const webhookUrl = `https://${"example".repeat(8)}.example.org/telegram/webhook`
    await page.route(path, (route) => route.fulfill({ json: { ...polling, webhookUrl } }))
    await page.goto("/?section=Telegram")
    await expect(page.getByText(webhookUrl, { exact: true })).toBeVisible()
    await page.getByRole("radio", { name: "Webhook" }).check()
    await expect(page.getByText(pending, { exact: true })).toBeVisible()
    const apply = page.getByRole("button", { name: label })
    await expect(apply).toBeEnabled()
    const launcher = await page.locator(".feedback-launcher").boundingBox()
    if (!launcher) throw new Error("Expected feedback launcher")
    expect((await apply.boundingBox())?.x).toBeGreaterThan(launcher.x + launcher.width)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}
