import { initialPolicy } from "@narumitw/sumire-policy"
import { Theme } from "@radix-ui/themes"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Inventory, Snapshot } from "./api.js"
import { setLocale } from "./i18n.js"
import enMessages from "./locales/en/providers.json"
import jaMessages from "./locales/ja/providers.json"
import zhTWMessages from "./locales/zh-tw/providers.json"
import { ModelRemovalImpact } from "./model-removal-impact.js"
import { ModelSettings } from "./model-settings.js"
import { ProviderEditor } from "./provider-editor.js"
import { withModelAvailability } from "./provider-policy.js"
import { Providers } from "./providers.js"

const inventory: Inventory = {
  tools: [],
  mcp: [],
  skills: [{ name: "example", description: "Detailed skill purpose must not be repeated" }],
  providers: [
    {
      id: "fixture",
      name: "Fixture",
      configured: true,
      apiKey: true,
      oauth: true,
      models: [{ id: "model", name: "Model", thinking: ["off"], reasoning: false, image: false }],
    },
    {
      id: "catalog",
      name: "Catalog only",
      configured: false,
      apiKey: true,
      oauth: false,
      models: [],
    },
  ],
}
afterEach(() => {
  setLocale("en")
})

describe("provider and model workflow presentation", () => {
  it("provides all three translations with the same interpolation fields", () => {
    const fields = (message: string) =>
      [...message.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort()
    const keys = Object.keys(enMessages) as (keyof typeof enMessages)[]
    for (const catalog of [enMessages, zhTWMessages, jaMessages]) {
      expect(Object.keys(catalog).sort()).toEqual([...keys].sort())
      for (const key of keys) {
        expect(catalog[key].trim(), key).not.toBe("")
        expect(fields(catalog[key]), key).toEqual(fields(enMessages[key]))
      }
    }
  })

  it.each([
    ["zh-TW", "已設定的供應商", "供應商 ID", "需要驗證", "模型移除影響", "機器人模型"],
    [
      "ja",
      "設定済みプロバイダー",
      "プロバイダー ID",
      "認証が必要",
      "モデル削除の影響",
      "ボットのモデル",
    ],
  ] as const)(
    "localizes provider setup and removal review in %s without changing metadata",
    (locale, directory, providerId, authentication, impact, botModel) => {
      setLocale(locale)
      const policy = initialPolicy()
      policy.models = ["fixture/model"]
      policy.model = "fixture/model"
      policy.thinking = "high"
      const before = structuredClone(policy)
      const html = renderToStaticMarkup(
        createElement(
          Theme,
          null,
          createElement(Providers, {
            snapshot: { policy, revision: 1, applied: 1, epoch: 1, status: "applied" } as Snapshot,
            inventory,
            csrf: "fixture",
            dirty: false,
            busy: false,
            error: "",
            savedPolicy: policy,
            onChange: vi.fn(),
            onPending: vi.fn(),
            run: vi.fn(),
            refresh: vi.fn(),
          }),
        ),
      )
      expect(html).toContain(directory)
      expect(html).toContain("Fixture")
      expect(html).toContain(
        'aria-label="' +
          (locale === "ja" ? "プロバイダー fixture を管理" : "管理供應商 fixture") +
          '"',
      )
      expect(html).not.toContain("Configured providers")
      const editor = renderToStaticMarkup(
        createElement(
          Theme,
          null,
          createElement(ProviderEditor, {
            initial: {
              id: "fixture",
              enabled: true,
              baseUrl: "https://example.com/v1",
              models: [
                {
                  id: "model",
                  name: "自訂模型",
                  reasoning: true,
                  image: true,
                  contextWindow: 100,
                  maxTokens: 50,
                },
              ],
            },
            onAdd: vi.fn(),
            onPending: vi.fn(),
            onDiscard: vi.fn(),
          }),
        ),
      )
      expect(editor).toContain(providerId)
      expect(editor).toContain("https://example.com/v1")
      expect(editor).toContain("自訂模型")
      expect(editor).not.toContain("Advanced model metadata")
      const setup = renderToStaticMarkup(
        createElement(
          Theme,
          null,
          createElement(ModelSettings, {
            policy,
            saved: policy,
            disabled: false,
            inventory: {
              ...inventory,
              providers: inventory.providers.map((provider) => ({
                ...provider,
                configured: false,
              })),
            },
            onChange: vi.fn(),
            onProvider: vi.fn(),
          }),
        ),
      )
      expect(setup).toContain(authentication)
      expect(setup).toContain("fixture/model")
      const removal = renderToStaticMarkup(
        createElement(ModelRemovalImpact, {
          before: policy,
          after: withModelAvailability(policy, []),
        }),
      )
      expect(removal).toContain(impact)
      expect(removal).toContain(botModel)
      expect(html).toContain(`aria-label="${botModel}"`)
      expect(removal).toContain("fixture/model")
      expect(removal).not.toContain(enMessages["model.restorationHelp"])
      expect(policy).toEqual(before)
    },
  )

  it("first renders configured/reference list with explicit management entry, without a wizard or use editor", () => {
    const policy = initialPolicy()
    const html = renderToStaticMarkup(
      createElement(
        Theme,
        null,
        createElement(Providers, {
          snapshot: { policy, revision: 1, applied: 1, epoch: 1, status: "applied" } as Snapshot,
          inventory,
          csrf: "fixture",
          dirty: false,
          busy: false,
          error: "",
          savedPolicy: policy,
          onChange: vi.fn(),
          onPending: vi.fn(),
          run: vi.fn(),
          refresh: vi.fn(),
        }),
      ),
    )
    expect(html).toContain('aria-label="Bot model"')
    expect(html).toContain('aria-label="Thinking level"')
    expect(html).toContain('aria-label="Configured providers"')
    expect(html).toContain("1 provider")
    expect(html).toContain('aria-label="Search providers"')
    expect(html).toContain('aria-label="Provider status"')
    expect(html).toContain("Manage provider fixture")
    expect(html).toContain("Add provider")
    expect(html).toContain("Credential configured")
    expect(html).not.toContain("Catalog only")
    expect(html.indexOf('aria-label="Bot model"')).toBeLessThan(
      html.indexOf('aria-label="Configured providers"'),
    )
    expect(html).not.toContain("Shared defaults")
    expect(html).not.toContain("chat override")
    expect(html).not.toContain("Choose model use")
    expect(html).not.toContain("Model setup steps")
  })

  it("reviews bot-wide removal, cleared selection, reset thinking, restore limits and GitHub impact", () => {
    const policy = initialPolicy()
    policy.models = ["fixture/model"]
    policy.model = "fixture/model"
    policy.thinking = "high"
    policy.privateUsers = [999999]
    policy.pausedChatIds = [999999]
    const html = renderToStaticMarkup(
      createElement(ModelRemovalImpact, {
        before: policy,
        after: withModelAvailability(policy, []),
      }),
    )
    expect(html).toContain('aria-label="Model removal impact"')
    expect(html).not.toContain("999999")
    expect(html).toContain("Allowed models: fixture/model → None (empty list)")
    expect(html).toContain("Thinking level: high → off")
    expect(html).toContain("Bot model: fixture/model → Not configured")
    expect(html).toContain("Restoring an allowed model does not restore")
    expect(html).toContain("All active chats, GitHub replies and issue analysis use the bot model")
    expect(html).toContain("Running jobs and pending replies were not checked")
    expect(
      renderToStaticMarkup(createElement(ModelRemovalImpact, { before: policy, after: policy })),
    ).toBe("")
  })

  it("keeps inline thinking validation without detailed tool/skill lists", () => {
    const policy = initialPolicy()
    policy.models = ["fixture/model"]
    policy.tools = ["private_tool_detail"]
    policy.skills = ["example"]
    policy.model = "fixture/model"
    policy.thinking = "max"
    const html = renderToStaticMarkup(
      createElement(
        Theme,
        {},
        createElement(ModelSettings, {
          policy,
          saved: initialPolicy(),
          inventory,
          disabled: false,
          onChange: vi.fn(),
          onProvider: vi.fn(),
        }),
      ),
    )
    expect(html).toContain("Bot model")
    expect(html).toContain("Choose a supported thinking level before saving")
    expect(html).toContain("This model selection is not saved yet.")
    expect(html).not.toContain("private_tool_detail")
    expect(html).not.toContain("Detailed skill purpose must not be repeated")
    expect(html).not.toContain("Default tool summary")
    expect(html).not.toContain("Default skill summary")
  })
})
