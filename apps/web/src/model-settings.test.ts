import { initialPolicy } from "@narumitw/sumire-policy"
import { afterEach, describe, expect, it } from "vitest"
import type { Inventory } from "./api.js"
import { setLocale } from "./i18n.js"
import { botModelOptions, selectBotModel, thinkingLabel } from "./model-settings.js"

const inventory: Inventory = {
  tools: [],
  mcp: [],
  providers: [
    {
      id: "fixture",
      name: "Fixture",
      configured: false,
      apiKey: true,
      oauth: false,
      models: [
        {
          id: "family/test",
          name: "Test",
          thinking: ["high", "off", "unknown"],
          reasoning: true,
          image: false,
        },
        {
          id: "reasoner",
          name: "Reasoner",
          thinking: ["low", "high"],
          reasoning: true,
          image: false,
        },
        { id: "empty", name: "Empty", thinking: [], reasoning: false, image: false },
        {
          id: "unknown",
          name: "Unknown",
          thinking: ["unsupported"],
          reasoning: false,
          image: false,
        },
        { id: "unapproved", name: "Unapproved", thinking: ["off"], reasoning: false, image: false },
      ],
    },
  ],
}
const policy = {
  ...initialPolicy(),
  privateUsers: [42],
  groups: [-100],
  pausedChatIds: [42],
  models: ["fixture/family/test", "fixture/empty", "fixture/missing", "fixture/unknown"],
}

afterEach(() => setLocale("en"))

describe("bot model selection", () => {
  it("translates thinking labels at call time without changing levels or unknown metadata", () => {
    expect(thinkingLabel("off")).toBe("off")
    setLocale("zh-TW")
    expect(thinkingLabel("off")).toBe("關閉")
    expect(thinkingLabel("high")).toBe("高")
    setLocale("ja")
    expect(thinkingLabel("off")).toBe("オフ")
    expect(thinkingLabel("minimal")).toBe("最小")
    expect(thinkingLabel("max")).toBe("最大")
    expect(thinkingLabel("external-level")).toBe("external-level")
    expect(selectBotModel(policy, inventory, "fixture/family/test").thinking).toBe("off")
  })

  it("offers only allowed models with usable metadata, without requiring credentials", () => {
    expect(botModelOptions(policy, inventory)).toEqual([
      { ref: "fixture/family/test", name: "Test", levels: ["high", "off"] },
    ])
    const disabled = { ...policy, providers: [{ id: "fixture", enabled: false, models: [] }] }
    expect(botModelOptions(disabled, inventory)).toEqual([])
    expect(selectBotModel(disabled, inventory, "fixture/family/test")).toBe(disabled)
  })

  it.each(["fixture/unapproved", "fixture/unknown", "fixture/empty", "fixture/missing"])(
    "does not grant or select %s",
    (ref) => expect(selectBotModel(policy, inventory, ref)).toBe(policy),
  )

  it("stages only the selected bot model, retaining compatible thinking, unavailable entries and access", () => {
    const before = { ...policy, thinking: "high" as const }
    const next = selectBotModel(before, inventory, "fixture/family/test")
    expect(next).toEqual({ ...before, model: "fixture/family/test" })
    expect(selectBotModel(next, inventory, "fixture/family/test")).toEqual(next)
    expect(before.model).toBeNull()
  })

  it("prefers off when changing away from unsupported thinking, otherwise uses a supported level", () => {
    const before = { ...policy, models: [...policy.models, "fixture/reasoner"] }
    const selected = selectBotModel(before, inventory, "fixture/reasoner")
    expect(selected).toEqual({ ...before, model: "fixture/reasoner", thinking: "low" })
    expect(selectBotModel(selected, inventory, "fixture/family/test")).toEqual({
      ...before,
      model: "fixture/family/test",
      thinking: "off",
    })
  })
})
