import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  Activity,
  type AuditEntry,
  auditValueLabel,
  groupActivity,
  ImportHistory,
  operationNames,
  outcomeNames,
} from "./activity.js"
import { auditSearch } from "./audit.js"
import { setLocale } from "./i18n.js"

afterEach(() => {
  vi.unstubAllEnvs()
  setLocale("en")
})

const base: AuditEntry = {
  id: 1,
  time: 1,
  actor: "42",
  operation: "settings.update",
  revision: 2,
  outcome: "saved",
  target: "settings",
}
describe("audit views", () => {
  it("translates known audit values at render time and keeps raw evidence and query values", () => {
    setLocale("zh-TW")
    expect(operationNames()["settings.update"]).toBe("已儲存設定")
    const html = renderToStaticMarkup(createElement(Activity, { entries: [base] }))
    expect(html).toContain("設定活動")
    expect(html).toContain("已儲存")
    expect(html).toContain("settings.update")
    expect(html).toContain("&quot;saved&quot;")
    expect(auditValueLabel("operation", "custom.operation")).toBe("custom.operation")
    const query = auditSearch(
      { actor: "42", operation: "settings.update", outcome: "saved", from: "", to: "" },
      100,
    )
    expect(query).toBe("offset=100&actor=42&operation=settings.update&outcome=saved")
    setLocale("ja")
    expect(operationNames()["settings.update"]).toBe("設定保存")
    expect(auditValueLabel("outcome", "saved")).toBe("保存済み")
  })

  it.each([
    ["en", "Saved", "Applied"],
    ["zh-TW", "已儲存", "已套用"],
    ["ja", "保存済み", "適用済み"],
  ] as const)(
    "localizes %s grouped result badges without changing raw outcomes",
    (locale, saved, applied) => {
      setLocale(locale)
      const entries = [base, { ...base, id: 2, operation: "settings.apply", outcome: "applied" }]
      const html = renderToStaticMarkup(createElement(Activity, { entries }))
      const heading = html.match(
        /class="[^"]*\bactivity-group-heading\b[^"]*">([\s\S]*?)<\/div>/,
      )?.[1]
      expect(heading).toBeDefined()
      expect(heading).toContain(`>${saved}</span>`)
      expect(heading).toContain(`>${applied}</span>`)
      expect(html).toContain("&quot;saved&quot;")
      expect(html).toContain("&quot;applied&quot;")
      expect(groupActivity(entries)).toEqual([entries])
    },
  )

  it("labels the current audit writer values without making the filters a closed enum", () => {
    // Verified against admin/{store,server,auth,import,mcp,application}.ts.
    expect(operationNames()).toEqual({
      "tools.register": "Tools registered",
      "skills.register": "Skills registered",
      "settings.update": "Settings saved",
      "settings.apply": "Settings application",
      "settings.shared-policy": "Migration to shared bot settings",
      "chat.model.update": "Chat model changed",
      "chat.access.approve": "Chat access approved",
      "telegram.transport.change": "Telegram mode change",
      "admin.login": "Administrator signed in",
      "admin.logout": "Administrator signed out",
      "admin.passkey.register": "Administrator passkey registered",
      "mcp.import": "MCP configuration imported",
      "mcp.update": "MCP configuration saved",
      "mcp.delete": "MCP server deleted",
      "models.import": "Model settings imported",
      "providers.import": "Provider settings imported",
      "provider.credential": "Provider credential changed",
      "provider.oauth.complete": "Provider sign-in completed",
    })
    expect(outcomeNames()).toEqual({
      saved: "Saved",
      migrated: "Migrated",
      applied: "Applied",
      failed: "Failed",
      stale: "Superseded",
      completed: "Completed",
      revoked: "Revoked",
      deleted: "Deleted",
      enabled: "Enabled",
      "imported; review required": "Imported — review required",
      "partial; review import report": "Partial import — review report",
    })
    for (const [value, label] of Object.entries(operationNames()))
      expect(auditValueLabel("operation", value)).toBe(label)
    for (const [value, label] of Object.entries(outcomeNames()))
      expect(auditValueLabel("outcome", value)).toBe(label)
  })
  it.each(["historical.operation", "constructor", "__proto__"])(
    "keeps unknown exact value %s readable and queryable",
    (value) => {
      expect(auditValueLabel("operation", value)).toBe(value)
      expect(auditValueLabel("outcome", value)).toBe(value)
      const params = new URLSearchParams(
        auditSearch({ actor: "", operation: value, outcome: value, from: "", to: "" }, 0),
      )
      expect(params.get("operation")).toBe(value)
      expect(params.get("outcome")).toBe(value)
    },
  )
  it("includes a Taipei record just after local midnight with exact filters and stable pagination", () => {
    vi.stubEnv("TZ", "Asia/Taipei")
    const params = new URLSearchParams(
      auditSearch(
        {
          actor: " 42 ",
          operation: "settings.apply",
          outcome: "failed",
          from: "2026-10-16",
          to: "2026-10-16",
        },
        100,
      ),
    )
    expect(Object.fromEntries(params)).toEqual({
      actor: "42",
      operation: "settings.apply",
      outcome: "failed",
      from: String(Date.parse("2026-10-15T16:00:00Z")),
      to: String(Date.parse("2026-10-16T15:59:59.999Z")),
      offset: "100",
    })
    const time = Date.parse("2026-10-15T16:30:00Z")
    const html = renderToStaticMarkup(createElement(Activity, { entries: [{ ...base, time }] }))
    expect(html).toContain("2026-10-15T16:30:00.000Z")
    expect(html).toContain("10/16/2026")
    expect(html).toContain("GMT+8")
    expect(() =>
      auditSearch(
        { actor: "", operation: "", outcome: "", from: "2026-10-17", to: "2026-10-16" },
        0,
      ),
    ).toThrow("Start date")
  })
  it.each([
    ["2026-03-08", "2026-03-08T05:00:00Z", "2026-03-09T03:59:59.999Z"],
    ["2026-11-01", "2026-11-01T04:00:00Z", "2026-11-02T04:59:59.999Z"],
  ])("includes the whole local day across the New York clock change on %s", (day, start, end) => {
    vi.stubEnv("TZ", "America/New_York")
    const params = new URLSearchParams(
      auditSearch({ actor: "", operation: "", outcome: "", from: day, to: day }, 0),
    )
    expect(params.get("from")).toBe(String(Date.parse(start)))
    expect(params.get("to")).toBe(String(Date.parse(end)))
  })

  it("distinguishes repeated local times in grouped records by offset", () => {
    vi.stubEnv("TZ", "America/New_York")
    const entries = [
      { ...base, time: Date.parse("2026-11-01T06:30:00Z") },
      { ...base, id: 2, time: Date.parse("2026-11-01T05:30:00Z") },
    ]
    const html = renderToStaticMarkup(createElement(Activity, { entries }))
    expect(html.match(/GMT-5/g)).toHaveLength(2)
    expect(html.match(/GMT-4/g)).toHaveLength(1)
  })

  it("clips a local day that crosses the epoch to non-negative API bounds", () => {
    vi.stubEnv("TZ", "Asia/Taipei")
    const filters = { actor: "", operation: "", outcome: "", from: "1970-01-01", to: "1970-01-01" }
    const params = new URLSearchParams(auditSearch(filters, 0))
    expect(params.get("from")).toBe("0")
    expect(params.get("to")).toBe(String(Date.parse("1970-01-01T15:59:59.999Z")))
    expect(() => auditSearch({ ...filters, from: "1969-12-31" }, 0)).toThrow("Enter valid dates.")
  })

  it.each(["2026-02-30", "2026-13-01", "invalid"])("rejects an invalid date %s", (to) => {
    expect(() => auditSearch({ actor: "", operation: "", outcome: "", from: "", to }, 0)).toThrow(
      "Enter valid dates.",
    )
  })

  it("distinguishes provider initialization from historical model imports", () => {
    const html = renderToStaticMarkup(
      createElement(ImportHistory, {
        reports: [
          { name: "providers", report: { providers: 2 } },
          { name: "models", report: { imported: 1 } },
        ],
      }),
    )
    expect(html).toContain("2 providers imported.")
    expect(html).toContain("1 model setting imported.")
  })
  it("preserves the newly paused count alongside migration and application history", () => {
    const entries = [
      { ...base, id: 2, operation: "settings.apply", outcome: "applied" },
      { ...base, operation: "settings.shared-policy", outcome: "migrated", target: "paused:12" },
    ]
    expect(groupActivity(entries)).toEqual([entries])
    const html = renderToStaticMarkup(createElement(Activity, { entries }))
    expect(html).toContain("Migration to shared bot settings")
    expect(html).toContain("paused:12")
    expect(html).toContain("Migrated")
  })
  it("groups retries without hiding failed application records", () => {
    const entries = [
      { ...base, id: 4, operation: "settings.apply", outcome: "applied" },
      { ...base, id: 3, operation: "settings.apply", outcome: "failed" },
      base,
    ]
    expect(groupActivity(entries)).toEqual([entries])
  })
  it("keeps unrelated events and targets separate, and never invents cross-page events", () => {
    const login = { ...base, id: 3, operation: "admin.login" }
    expect(groupActivity([base, login, { ...base, id: 4 }])).toHaveLength(3)
    expect(groupActivity([base, { ...base, id: 5, target: "chat:42" }])).toHaveLength(2)
    expect(groupActivity([{ ...base, revision: 3 }, base])).toHaveLength(2)
    expect(groupActivity([base])).toEqual([[base]])
    expect(groupActivity([])).toEqual([])
  })
})
