import { describe, expect, it } from "vitest"
import {
  commandIds,
  effectivePolicy,
  initialPolicy,
  isChatAllowed,
  isChatApproved,
  POLICY_MAX_NAMES,
  policySchema,
  validateReferences,
} from "../src/index.js"

describe("shared policy", () => {
  it("starts denied with independent lists and no model fallback", () => {
    const policy = initialPolicy()
    expect(policySchema.parse(policy)).toEqual(policy)
    expect(isChatAllowed(policy, 42)).toBe(false)
    expect(isChatAllowed(policy, -100)).toBe(false)
    policy.tools.push("read")
    policy.skills.push("review")
    policy.models.push("fixture/test")
    policy.githubNotifications.allowedUsernames.push("octocat")
    expect(effectivePolicy(policy)).toEqual({
      tools: ["read"],
      skills: ["review"],
      servers: [],
      models: ["fixture/test"],
      model: null,
      thinking: "off",
    })
    expect(initialPolicy()).toMatchObject({
      tools: [],
      skills: [],
      models: [],
      githubNotifications: { allowedUsernames: [] },
    })
  })

  it("defaults only a missing command policy, with independent selections in menu order", () => {
    expect(commandIds).toEqual([
      "start",
      "help",
      "f",
      "t",
      "bash",
      "reset",
      "cancel",
      "id",
      "allow",
      "admin",
    ])
    const { slashCommands, ...legacy } = initialPolicy()
    expect(slashCommands).toEqual({ paused: false, enabled: commandIds })
    slashCommands.enabled.pop()
    expect(policySchema.parse(legacy).slashCommands).toEqual({ paused: false, enabled: commandIds })
    expect(initialPolicy().slashCommands.enabled).toEqual(commandIds)
    for (const paused of [false, true]) {
      for (const enabled of [[], ["admin", "bash", "f"]]) {
        expect(
          policySchema.parse({ ...legacy, slashCommands: { paused, enabled } }).slashCommands,
        ).toEqual({ paused, enabled: enabled.length ? ["f", "bash", "admin"] : [] })
      }
    }
  })

  it("rejects partial, malformed and ambiguous command policies", () => {
    for (const slashCommands of [
      null,
      [],
      {},
      { paused: true },
      { enabled: [] },
      { paused: 0, enabled: [] },
      { paused: true, enabled: [], extra: false },
      ...[null, "help", [1], ["help", "help"], ["unknown"], ["/help"], ["HELP"]].map((enabled) => ({
        paused: false,
        enabled,
      })),
    ]) {
      expect(policySchema.safeParse({ ...initialPolicy(), slashCommands }).success).toBe(false)
    }
  })

  it("rejects legacy settings and malformed access state", () => {
    for (const patch of [
      { defaults: {} },
      { chats: {} },
      { chats: { "42": { enabled: false } } },
      { thinking: null },
      { pausedChatIds: [43] },
      { pausedChatIds: [42, 42] },
      { pausedChatIds: [0] },
      { pausedChatIds: undefined },
    ]) {
      expect(
        policySchema.safeParse({ ...initialPolicy(), privateUsers: [42], ...patch }).success,
      ).toBe(false)
    }
  })

  it("validates and normalizes GitHub mention authors without accepting legacy Telegram IDs", () => {
    for (const githubNotifications of [
      null,
      [],
      {},
      { allowedUserIds: [] },
      { allowedUserIds: [42] },
      { allowedUsernames: [], allowedUserIds: [] },
      { allowedUsernames: null },
      { allowedUsernames: "octocat" },
      { allowedUsernames: [42] },
      ...[
        "",
        "-cat",
        "cat-",
        "two--hyphens",
        "@cat",
        "cat.name",
        "cat_name",
        " cat",
        "cat ",
        "cat\n",
        "cat\r\n",
        "cat\u2028",
        "cat\u0000",
        "猫",
        "a".repeat(40),
      ].map((username) => ({ allowedUsernames: [username] })),
      { allowedUsernames: ["octocat", "OCTOCAT"] },
      { allowedUsernames: ["octocat", "octocat"] },
      { allowedUsernames: [], extra: true },
      { allowedUsernames: Array.from({ length: 1001 }, (_, i) => `user-${i}`) },
    ]) {
      expect(policySchema.safeParse({ ...initialPolicy(), githubNotifications }).success).toBe(
        false,
      )
    }
    const allowedUsernames = Array.from({ length: 1000 }, (_, i) => `user-${i}`)
    expect(
      policySchema.parse({ ...initialPolicy(), githubNotifications: { allowedUsernames } })
        .githubNotifications.allowedUsernames,
    ).toEqual(allowedUsernames)
    expect(
      policySchema.parse({
        ...initialPolicy(),
        githubNotifications: { allowedUsernames: ["OctoCat", "A-1", "9", "a".repeat(39)] },
      }).githubNotifications.allowedUsernames,
    ).toEqual(["octocat", "a-1", "9", "a".repeat(39)])
  })

  it("validates skill names, duplicates, and list capacity", () => {
    for (const skills of [
      [""],
      ["x".repeat(257)],
      ["review", "review"],
      Array.from({ length: POLICY_MAX_NAMES + 1 }, (_, i) => `skill-${i}`),
    ]) {
      expect(policySchema.safeParse({ ...initialPolicy(), skills }).success).toBe(false)
    }
  })

  it("keeps approvals and pauses separate from shared capabilities", () => {
    const policy = policySchema.parse({
      ...initialPolicy(),
      privateUsers: [42],
      groups: [-100],
      tools: ["read"],
      skills: ["review"],
    })
    const shared = effectivePolicy(policy)
    expect(isChatAllowed(policy, 42)).toBe(true)
    expect(isChatAllowed(policy, -100)).toBe(true)
    policy.pausedChatIds.push(-100)
    expect(isChatApproved(policy, -100)).toBe(true)
    expect(isChatAllowed(policy, -100)).toBe(false)
    expect(isChatAllowed(policy, 42)).toBe(true)
    expect(isChatApproved(policy, 43)).toBe(false)
    expect(effectivePolicy(policy)).toEqual(shared)
  })

  it("filters disabled providers and rejects referenced disabled providers", () => {
    const policy = initialPolicy()
    policy.models = ["fixture/model"]
    policy.model = "fixture/model"
    policy.providers = [{ id: "fixture", enabled: false, models: [] }]
    expect(effectivePolicy(policy)).toMatchObject({ models: [], model: null })
    expect(() => validateReferences(policy)).toThrow("Provider is still referenced")
  })

  it("retains strict schema validation and model reference checks", () => {
    expect(policySchema.safeParse({ ...initialPolicy(), secret: "invalid" }).success).toBe(false)
    expect(policySchema.safeParse({ ...initialPolicy(), privateUsers: [-1] }).success).toBe(false)
    expect(policySchema.safeParse({ ...initialPolicy(), tools: ["read", "read"] }).success).toBe(
      false,
    )
    const policy = initialPolicy()
    policy.model = "fixture/unknown"
    expect(() => validateReferences(policy)).toThrow("Allowed models")
    expect(effectivePolicy(policy).model).toBeNull()
  })
})
