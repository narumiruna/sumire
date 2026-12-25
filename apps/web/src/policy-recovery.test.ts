import { initialPolicy, type Policy, policySchema } from "@narumitw/sumire-policy"
import { afterEach, describe, expect, it } from "vitest"
import { setLocale } from "./i18n.js"
import { recoverPolicy } from "./policy-recovery.js"

function policies() {
  const base = initialPolicy()
  return { base, draft: structuredClone(base), latest: structuredClone(base) }
}

describe("localized policy recovery", () => {
  afterEach(() => setLocale("en"))

  it.each([
    {
      locale: "zh-TW",
      labels: [
        "已授權的工具",
        "已啟用的技能",
        "已授權的 MCP 伺服器",
        "允許的模型",
        "模型",
        "思考層級",
        "供應商設定與順序",
        "GitHub 提及作者",
        "私人訊息存取權",
        "群組／頻道存取權",
      ],
    },
    {
      locale: "ja",
      labels: [
        "許可されたツール",
        "有効なスキル",
        "許可された MCP サーバー",
        "許可されたモデル",
        "モデル",
        "思考レベル",
        "プロバイダーの設定と順序",
        "GitHub メンションの投稿者",
        "ダイレクトメッセージのアクセス権",
        "グループ／チャンネルのアクセス権",
      ],
    },
  ] as const)("uses $locale labels without changing recovery values, IDs, or choices", (text) => {
    const { base, draft, latest } = policies()
    for (const key of ["tools", "skills", "servers", "models"] as const) {
      draft[key] = ["local-value"]
      latest[key] = ["saved-value"]
    }
    draft.privateUsers = [42]
    latest.privateUsers = [43]
    draft.groups = [-42]
    latest.groups = [-43]
    draft.providers = [{ id: "local-provider", enabled: true, models: [] }]
    latest.providers = [{ id: "saved-provider", enabled: false, models: [] }]
    draft.githubNotifications.allowedUsernames = ["octocat"]
    latest.githubNotifications.allowedUsernames = ["hubot"]
    draft.model = "local-provider/model"
    latest.model = "saved-provider/model"
    draft.thinking = "high"
    latest.thinking = "low"
    draft.pausedChatIds = [42]
    latest.pausedChatIds = [-43]
    const original = structuredClone({ base, draft, latest })
    const english = recoverPolicy(base, draft, latest)
    const choices = Object.fromEntries(english.changes.map(({ id }) => [id, "draft" as const]))
    const chosen = recoverPolicy(base, draft, latest, choices)

    setLocale(text.locale)
    const result = recoverPolicy(base, draft, latest)
    expect(result.changes.map(({ label }) => label)).toEqual(text.labels)
    expect(result.policy).toEqual(english.policy)
    expect(result.unresolved).toBe(10)
    expect(result.changes.map(({ label: _, ...change }) => change)).toEqual(
      english.changes.map(({ label: _, ...change }) => change),
    )
    const resolved = recoverPolicy(base, draft, latest, choices)
    expect(resolved.policy).toEqual(chosen.policy)
    expect(resolved.policy).toEqual(draft)
    expect(resolved.unresolved).toBe(0)
    expect({ base, draft, latest }).toEqual(original)

    setLocale("en")
    expect(recoverPolicy(base, draft, latest)).toEqual(english)
  })
})

describe("policy recovery", () => {
  it("recovers pause separately but never merges two command selections", () => {
    const { base, draft, latest } = policies()
    draft.slashCommands.enabled = []
    latest.slashCommands.paused = true
    const reapplied = recoverPolicy(base, draft, latest)
    expect(reapplied.unresolved).toBe(0)
    expect(reapplied.policy.slashCommands).toEqual({ paused: true, enabled: [] })

    latest.slashCommands.enabled = ["start"]
    const conflict = recoverPolicy(base, draft, latest)
    expect(conflict.unresolved).toBe(1)
    expect(conflict.changes[0]).toMatchObject({
      id: "slashCommands.enabled",
      label: "Slash commands",
      state: "conflict",
    })
    for (const choice of ["draft", "saved"] as const) {
      const result = recoverPolicy(base, draft, latest, { "slashCommands.enabled": choice })
      expect(result.unresolved).toBe(0)
      expect(result.policy.slashCommands).toEqual({
        paused: true,
        enabled: choice === "draft" ? [] : ["start"],
      })
    }
  })

  it("recovers mention author edits without unioning concurrent grants or revocations", () => {
    const { base, draft, latest } = policies()
    base.githubNotifications.allowedUsernames = ["octocat"]
    draft.githubNotifications.allowedUsernames = []
    latest.githubNotifications.allowedUsernames = ["octocat", "hubot"]
    const result = recoverPolicy(base, draft, latest)
    expect(result.unresolved).toBe(1)
    expect(result.changes[0]).toMatchObject({
      id: "githubNotifications",
      label: "GitHub mention authors",
      state: "conflict",
    })
    expect(result.policy.githubNotifications.allowedUsernames).toEqual(["octocat", "hubot"])
    expect(
      recoverPolicy(base, draft, latest, { githubNotifications: "draft" }).policy
        .githubNotifications.allowedUsernames,
    ).toEqual([])
    latest.githubNotifications.allowedUsernames = ["octocat"]
    expect(recoverPolicy(base, draft, latest).policy.githubNotifications.allowedUsernames).toEqual(
      [],
    )
  })
  it("keeps concurrent values outside local edits", () => {
    const { base, draft, latest } = policies()
    draft.thinking = "high"
    latest.privateUsers = [42]
    latest.pausedChatIds = [42]
    const result = recoverPolicy(base, draft, latest)
    expect(result.policy.privateUsers).toEqual([42])
    expect(result.policy.pausedChatIds).toEqual([42])
    expect(result.policy.thinking).toBe("high")
    expect(result.unresolved).toBe(0)
    expect(result.changes.map((change) => change.id)).toEqual(["thinking"])
  })

  it("requires an explicit choice for overlapping changes", () => {
    const { base, draft, latest } = policies()
    draft.thinking = "high"
    latest.thinking = "low"
    const unresolved = recoverPolicy(base, draft, latest)
    expect(unresolved.unresolved).toBe(1)
    expect(unresolved.policy.thinking).toBe("low")
    expect(unresolved.changes[0]?.state).toBe("conflict")
    expect(recoverPolicy(base, draft, latest, { thinking: "draft" }).policy.thinking).toBe("high")
    expect(recoverPolicy(base, draft, latest, { thinking: "saved" }).policy.thinking).toBe("low")
  })

  it.each(["tools", "skills", "servers", "models", "privateUsers", "groups"] as const)(
    "treats %s as an atomic list without combining members",
    (key) => {
      const { base, draft, latest } = policies()
      Object.assign(draft, {
        [key]: [key === "privateUsers" ? 42 : key === "groups" ? -42 : "local"],
      })
      Object.assign(latest, {
        [key]: [key === "privateUsers" ? 43 : key === "groups" ? -43 : "saved"],
      })
      expect(recoverPolicy(base, draft, latest).unresolved).toBe(1)
      const result = recoverPolicy(base, draft, latest, { [key]: "draft" })
      expect(result.unresolved).toBe(0)
      expect(result.policy[key]).toEqual(draft[key])
    },
  )

  it("preserves provider order and treats provider configuration as one value", () => {
    const { base, draft, latest } = policies()
    base.providers = [
      { id: "a", enabled: true, models: [] },
      { id: "b", enabled: true, models: [] },
    ]
    draft.providers = structuredClone([...base.providers].reverse())
    latest.providers = structuredClone(base.providers)
    latest.providers[0] = { id: "a", enabled: false, models: [] }
    const result = recoverPolicy(base, draft, latest)
    expect(result.unresolved).toBe(1)
    expect(result.policy.providers).toEqual(latest.providers)
    expect(recoverPolicy(base, draft, latest, { providers: "draft" }).policy.providers).toEqual(
      draft.providers,
    )
  })

  it.each([
    ["privateUsers", 42],
    ["groups", -100],
  ] as const)(
    "recovers %s pauses and approvals together when a pause conflicts with revocation",
    (scope, id) => {
      const { base, draft, latest } = policies()
      base[scope] = [id]
      draft[scope] = [id]
      draft.pausedChatIds = [id]
      for (const [local, remote] of [
        [draft, latest],
        [latest, draft],
      ] as const) {
        const conflict = recoverPolicy(base, local, remote)
        expect(conflict.unresolved).toBe(1)
        expect(conflict.policy).toEqual(remote)
        expect(conflict.changes).toEqual([
          expect.objectContaining({ id: scope, state: "conflict" }),
        ])
        const chosen = recoverPolicy(base, local, remote, { [scope]: "draft" })
        expect(chosen.unresolved).toBe(0)
        expect(policySchema.parse(chosen.policy)).toEqual(local)
        expect(recoverPolicy(base, local, remote, { [scope]: "saved" }).policy).toEqual(remote)
      }
    },
  )

  it("keeps changes to private access independent from newly paused groups", () => {
    const { base, draft, latest } = policies()
    base.privateUsers = [42]
    latest.privateUsers = [42]
    latest.groups = [-100]
    latest.pausedChatIds = [-100]
    draft.privateUsers = [43]
    draft.pausedChatIds = [43]
    const result = recoverPolicy(base, draft, latest)
    expect(result.unresolved).toBe(0)
    expect(result.policy.privateUsers).toEqual([43])
    expect(result.policy.groups).toEqual([-100])
    expect(result.policy.pausedChatIds).toEqual([43, -100])
  })

  it("retains an explicit empty list and unconfigured model in a draft", () => {
    const { base, draft, latest } = policies()
    base.models = ["fixture/model"]
    base.model = "fixture/model"
    base.thinking = "high"
    Object.assign(latest, structuredClone(base))
    const result = recoverPolicy(base, draft, latest)
    expect(result.unresolved).toBe(0)
    expect(result.policy).toEqual(draft)
    expect(result.changes.map((change) => change.id)).toEqual(["models", "model", "thinking"])
  })

  it("recognizes identical drafts as already saved, independent of object key order", () => {
    const { base, draft, latest } = policies()
    draft.providers = [{ id: "fixture", enabled: true, models: [] }]
    latest.providers = [{ models: [], enabled: true, id: "fixture" }]
    const result = recoverPolicy(base, draft, latest)
    expect(result.unresolved).toBe(0)
    expect(result.policy).toEqual(latest)
    expect(result.changes[0]?.state).toBe("saved")
  })

  it("requires a choice for edits that undo an unconfirmed submitted change", () => {
    const { base, draft, latest } = policies()
    const submitted = structuredClone(base)
    submitted.privateUsers = [42]
    submitted.thinking = "high"
    submitted.pausedChatIds = [42]
    submitted.tools = ["test"]
    Object.assign(latest, structuredClone(submitted))
    const result = recoverPolicy(base, draft, latest, {}, submitted)
    expect(result.unresolved).toBe(3)
    expect(result.changes.map((change) => change.id)).toEqual(["tools", "thinking", "privateUsers"])
    const restored = recoverPolicy(
      base,
      draft,
      latest,
      { privateUsers: "draft", thinking: "draft", tools: "draft" },
      submitted,
    )
    expect(restored.unresolved).toBe(0)
    expect(restored.policy).toEqual(base)
  })

  it("does not let a supplied choice alter a field that was not edited locally", () => {
    const { base, draft, latest } = policies()
    latest.thinking = "high"
    const result = recoverPolicy(base, draft, latest, { thinking: "draft" })
    expect(result.changes).toEqual([])
    expect(result.policy.thinking).toBe("high")
  })

  it("does not mutate or alias any input policy or change value", () => {
    const { base, draft, latest } = policies()
    draft.privateUsers = [42]
    draft.pausedChatIds = [42]
    const originals = [base, draft, latest].map((policy) => structuredClone(policy))
    const result = recoverPolicy(base, draft, latest)
    result.policy.privateUsers.push(43)
    result.policy.pausedChatIds.push(43)
    const retained = result.changes[0]?.draft as { approved: number[]; paused: number[] }
    expect(retained).toEqual({ approved: [42], paused: [42] })
    retained.approved.push(44)
    retained.paused.push(44)
    expect([base, draft, latest]).toEqual(originals)
  })

  it("is deterministic for all supported recovery units", () => {
    const { base, draft, latest } = policies()
    draft.model = "fixture/model"
    draft.models = [draft.model]
    draft.thinking = "high"
    const first = recoverPolicy(base, draft, latest)
    expect(first).toEqual(recoverPolicy(base, draft, latest))
    expect(first.changes.map((change) => change.id)).toEqual(["models", "model", "thinking"])
    const copy: Policy = first.policy
    expect(copy.model).toBe("fixture/model")
  })
})
