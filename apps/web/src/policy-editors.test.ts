import { Theme } from "@radix-ui/themes"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { setLocale } from "./i18n.js"
import { Field, ModelAvailability, SecretFields } from "./policy-editors.js"

afterEach(() => setLocale("en"))

describe("shared policy editors", () => {
  it.each([
    ["zh-TW", "允許模型", "MCP 機密替換"],
    ["ja", "許可モデル", "MCP シークレットの置換"],
  ] as const)(
    "localizes controls in %s without changing model references or staging secrets",
    (locale, label, secret) => {
      setLocale(locale)
      const onChange = vi.fn()
      const onPending = vi.fn()
      const models = ["fixture/test", "other/second"]
      const html = renderToStaticMarkup(
        createElement(
          Theme,
          null,
          createElement(ModelAvailability, { value: models, saved: models, onChange }),
          createElement(SecretFields, { onChange, onPending }),
        ),
      )
      expect(html).toContain(`<legend>${label}</legend>`)
      expect(html).toContain(`<legend>${secret}</legend>`)
      expect(html).toContain('aria-label="fixture/test"')
      expect(html).toContain('aria-label="other/second"')
      expect(html.match(/role="checkbox"/g)).toHaveLength(2)
      expect(html).not.toContain("Inherit default")
      expect(html).not.toContain("Shared defaults")
      expect(onChange).not.toHaveBeenCalled()
      expect(onPending).not.toHaveBeenCalled()
    },
  )
  it("keeps masked replacement inputs distinct from ordinary text fields", () => {
    const field = (secret: boolean) =>
      renderToStaticMarkup(
        createElement(Field, { id: "test", label: "Label", value: "", onChange: vi.fn(), secret }),
      )
    expect(field(true)).toContain('type="password"')
    expect(field(true)).toContain('autoComplete="new-password"')
    expect(field(false)).toContain('type="text"')
    expect(field(false)).toContain('autoComplete="off"')
  })
  it("keeps removed models visible alongside other providers when reopening a draft", () => {
    const html = renderToStaticMarkup(
      createElement(ModelAvailability, {
        saved: ["fixture/old", "other/kept"],
        value: ["other/kept", "fixture/new"],
        onChange: vi.fn(),
      }),
    )
    expect(html.match(/role="checkbox"/g)).toHaveLength(3)
    expect(html).toContain('aria-label="fixture/old"')
    expect(html).toContain('aria-label="other/kept"')
    expect(html).toContain('aria-label="fixture/new"')
    expect(html.match(/aria-checked="false"/g)).toHaveLength(1)
  })
  it("shows an explicit empty allowed list without inheritance or automatic selection", () => {
    const onChange = vi.fn()
    const html = renderToStaticMarkup(
      createElement(ModelAvailability, { value: [], saved: [], onChange }),
    )
    expect(html).toContain("<legend>Allowed models</legend>")
    expect(html).toContain("No models allowed. Open a provider to add a model.")
    expect(html).not.toContain('role="checkbox"')
    expect(onChange).not.toHaveBeenCalled()
  })
})
