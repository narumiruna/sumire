import { effectivePolicy, initialPolicy, validateReferences } from "@narumitw/sumire-policy"
import { describe, expect, it } from "vitest"
import type { Inventory, Policy } from "./api.js"
import {
  configuredProviders,
  loginUrl,
  modelRemovalImpact,
  providerReferences,
  providerSelection,
  searchProviders,
  withModelAvailability,
  withProviderModel,
} from "./provider-policy.js"

const policy: Policy = {
  ...initialPolicy(),
  tools: ["bash"],
  servers: ["fixture"],
  models: ["old/model"],
  model: "old/model",
  thinking: "high",
  privateUsers: [42],
  groups: [-42],
  pausedChatIds: [42],
}

describe("provider selection", () => {
  it("preserves slashes in model IDs", () => {
    expect(providerSelection({ ...policy, model: "vendor/family/model" })).toEqual({
      provider: "vendor",
      model: "family/model",
    })
  })

  it("does not infer a model from the allowed list or provider configuration", () => {
    expect(
      providerSelection({
        ...policy,
        model: null,
        providers: [{ id: "old", enabled: true, models: [] }],
      }),
    ).toEqual({ provider: "", model: "" })
  })

  it("adds only the selected model and preserves the current model, thinking and chat access", () => {
    const result = withProviderModel(policy, "new/vendor/model")
    expect(result).toEqual({ ...policy, models: ["old/model", "new/vendor/model"] })
    expect(policy.models).toEqual(["old/model"])
    expect(withProviderModel(result, "new/vendor/model")).toEqual(result)
  })

  it("does not select the first allowed model automatically", () => {
    const before = initialPolicy()
    expect(withProviderModel(before, "old/model")).toEqual({ ...before, models: ["old/model"] })
  })
})

describe("model availability policy", () => {
  it("clears a removed selection and resets thinking without falling back to another allowed model", () => {
    const before = { ...policy, models: ["old/model", "new/model"] }
    const original = structuredClone(before)
    const result = withModelAvailability(before, ["new/model"])
    expect(result).toEqual({ ...before, models: ["new/model"], model: null, thinking: "off" })
    expect(() => validateReferences(result)).not.toThrow()
    expect(effectivePolicy(result).model).toBeNull()
    expect(before).toEqual(original)
    expect(withModelAvailability(result, ["new/model"])).toEqual(result)
  })

  it("preserves the surviving model and thinking when other models are removed", () => {
    const before = { ...policy, models: ["old/model", "new/model", "other/model"] }
    const result = withModelAvailability(before, ["old/model"])
    expect(result).toEqual(policy)
    expect(effectivePolicy(result)).toMatchObject({ model: "old/model", thinking: "high" })
    expect(() => validateReferences(result)).not.toThrow()
  })

  it("keeps an empty list valid and does not restore a removed selection implicitly", () => {
    const removed = withModelAvailability(policy, [])
    expect(removed).toEqual({ ...policy, models: [], model: null, thinking: "off" })
    expect(() => validateReferences(removed)).not.toThrow()
    expect(withModelAvailability(removed, ["old/model"])).toEqual({
      ...removed,
      models: ["old/model"],
    })
  })

  it("retains unrelated invalid drafts for validation instead of silently repairing them", () => {
    const before = { ...policy, model: "missing/model" }
    const result = withModelAvailability(before, [])
    expect(result).toEqual({ ...before, models: [] })
    expect(() => validateReferences(result)).toThrow("missing/model")
  })
})

describe("model removal impact", () => {
  it("compares the cumulative staged policy including restored permissions and reset thinking", () => {
    const before = { ...policy, models: ["old/model", "other/model"] }
    const original = structuredClone(before)
    const after = withModelAvailability(withModelAvailability(before, ["other/model"]), [])
    expect(modelRemovalImpact(before, after)).toEqual({
      saved: effectivePolicy(before),
      draft: effectivePolicy(after),
      removed: ["old/model", "other/model"],
    })
    const restored = withModelAvailability(after, before.models)
    expect(modelRemovalImpact(before, restored)).toMatchObject({
      removed: [],
      saved: { model: "old/model", thinking: "high" },
      draft: { model: null, thinking: "off", models: before.models },
    })
    expect(before).toEqual(original)
    expect(modelRemovalImpact(before, before)).toBeNull()
  })

  it("shows a blocked provider before save, without substituting another model", () => {
    const draft = { ...policy, providers: [{ id: "old", enabled: false, models: [] }] }
    expect(modelRemovalImpact(policy, draft)).toMatchObject({
      removed: ["old/model"],
      draft: { models: [], model: null },
    })
    expect(() => validateReferences(draft)).toThrow()
  })

  it("includes removals that do not change the bot model", () => {
    const before = { ...policy, models: ["old/model", "other/model"] }
    expect(modelRemovalImpact(before, policy)).toMatchObject({
      removed: ["other/model"],
      draft: { model: "old/model", thinking: "high" },
    })
  })
})

describe("provider list and references", () => {
  const inventory: Inventory = {
    tools: [],
    mcp: [],
    providers: [
      {
        id: "configured",
        name: "Configured",
        configured: true,
        apiKey: true,
        oauth: false,
        models: [],
      },
      {
        id: "catalog",
        name: "Catalog only",
        configured: false,
        apiKey: true,
        oauth: false,
        models: [],
      },
      { id: "old", name: "Old", configured: false, apiKey: true, oauth: false, models: [] },
    ],
  }
  it("lists configured and all policy reference sources, not the unconfigured catalog", () => {
    const before: Policy = {
      ...policy,
      providers: [{ id: "endpoint", enabled: false, models: [] }],
      model: "selected/model",
      models: ["allowed/model", "old/model"],
    }
    const result = configuredProviders(before, inventory)
    expect(result.map((entry) => entry.id)).toEqual([
      "allowed",
      "configured",
      "endpoint",
      "old",
      "selected",
    ])
    expect(result.find((entry) => entry.id === "selected")).toMatchObject({
      name: "selected",
      configured: null,
    })
    expect(result.find((entry) => entry.id === "old")?.configured).toBe(false)
    expect(configuredProviders(initialPolicy(), { providers: [], tools: [], mcp: [] })).toEqual([])
  })
  it("keeps saved providers reachable but shows the draft after removing their last model", () => {
    const result = configuredProviders(initialPolicy(), inventory, policy)
    expect(result.find((entry) => entry.id === "old")?.references).toEqual({
      allowed: [],
      model: null,
    })
  })

  it("searches names and IDs while excluding managed providers and repeated catalog IDs", () => {
    const managed = configuredProviders(initialPolicy(), inventory, policy)
    const catalog = [...inventory.providers, ...inventory.providers]
    expect(searchProviders(managed, "  OLD ").map((item) => item.id)).toEqual(["old"])
    expect(searchProviders(catalog, "O", managed).map((item) => item.id)).toEqual(["catalog"])
    expect(searchProviders(catalog, " only ", managed)).toEqual([inventory.providers[1]])
    expect(searchProviders(catalog, "old", managed)).toEqual([])
    expect(searchProviders(catalog, "")).toEqual(inventory.providers)
  })

  it("uses exact provider IDs for the current model and allowed references", () => {
    const before = { ...policy, models: ["old/model", "old/other", "oldish/model"] }
    expect(providerReferences(before, "old")).toEqual({
      allowed: ["old/model", "old/other"],
      model: "old/model",
    })
    expect(providerReferences(before, "oldish")).toEqual({ allowed: ["oldish/model"], model: null })
    expect(providerReferences(before, "catalog")).toEqual({ allowed: [], model: null })
  })
})

describe("provider sign-in links", () => {
  it("allows HTTP(S) links but rejects executable schemes and credentials", () => {
    expect(loginUrl("https://example.test/login?state=fixture")).toBe(
      "https://example.test/login?state=fixture",
    )
    for (const value of [
      undefined,
      "",
      "invalid",
      "javascript:alert(1)",
      "data:text/html,fixture",
      "https://user:secret@example.test",
    ])
      expect(loginUrl(value)).toBeUndefined()
  })
})
