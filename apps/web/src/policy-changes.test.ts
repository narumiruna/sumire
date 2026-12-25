import { initialPolicy } from "@narumitw/sumire-policy"
import { afterEach, describe, expect, it } from "vitest"
import type { ProviderSettings } from "./api.js"
import { setLocale } from "./i18n.js"
import {
  mcpGateImpacts,
  policyChangeCount,
  policyChangeEntries,
  policyChanges,
  withChatAccess,
} from "./policy-changes.js"

const impact = "applies to all active chats; does not grant chat access."
const providerImpact = "shared by all active chats."
const selectionCases = [
  {
    key: "tools",
    label: "Authorized tools",
    value: ["sensitive-tool"],
    page: "Tool permissions",
    selector: "#default-tool-permissions",
  },
  {
    key: "skills",
    label: "Enabled skills",
    value: ["sensitive-skill"],
    page: "Skills",
    selector: "#skill-search",
  },
  {
    key: "servers",
    label: "Authorized MCP servers",
    value: ["sensitive-server"],
    page: "Tool permissions",
    selector: "#default-tool-permissions",
  },
  {
    key: "models",
    label: "Allowed models",
    value: ["sensitive-provider/private-model"],
    page: "Model Providers",
    selector: "#model-availability",
  },
  {
    key: "model",
    label: "Model",
    value: "sensitive-provider/private-model",
    page: "Model Providers",
    selector: "#bot-model-selection",
  },
  {
    key: "thinking",
    label: "Thinking level",
    value: "high",
    page: "Model Providers",
    selector: "#bot-thinking-selection",
  },
] as const
const providerModel: ProviderSettings["models"][number] = {
  id: "private-model",
  name: "Sensitive model name",
  reasoning: false,
  image: false,
  contextWindow: 8000,
  maxTokens: 1000,
}
const provider: ProviderSettings = {
  id: "private-provider",
  enabled: true,
  baseUrl: "https://user:secret@private.example.test/endpoint?key=token",
  api: "openai-completions",
  models: [providerModel],
}

describe("typed policy review destinations", () => {
  it("reviews pausing and individual command edits separately with their consequences", () => {
    const saved = initialPolicy()
    const draft = structuredClone(saved)
    draft.slashCommands.paused = true
    draft.slashCommands.enabled = draft.slashCommands.enabled.filter((id) => id !== "cancel")
    const entries = policyChangeEntries(saved, draft)
    expect(policyChangeCount(saved, draft)).toBe(2)
    expect(entries.map(({ targets }) => targets)).toEqual([
      [{ page: "Slash commands", selector: "#command-pause" }],
      [{ page: "Slash commands", selector: "#command-cancel" }],
    ])
    expect(entries[0]?.label).toContain("Pause all commands")
    expect(entries[0]?.label).toContain("Browser sign-in")
    expect(entries[0]?.label).toContain("cannot request access with /allow")
    expect(entries[1]?.label).toContain("Abort streaming")
    expect(policyChanges(draft, saved)).toEqual(["Resume selected commands", "Enable /cancel"])
  })

  it("reviews username additions and removals without changing other access", () => {
    const saved = initialPolicy()
    saved.githubNotifications.allowedUsernames = ["octocat"]
    const draft = structuredClone(saved)
    draft.githubNotifications.allowedUsernames = ["hubot"]
    expect(policyChangeCount(saved, draft)).toBe(2)
    expect(policyChangeEntries(saved, draft)).toEqual(
      ["add username hubot", "remove username octocat"].map((action) => ({
        label: `GitHub mentions: ${action} — automatic replies on GitHub; no Telegram chat or tool permission dependency.`,
        targets: [{ page: "GitHub mentions", selector: "#github-mention-authors" }],
      })),
    )
    expect(draft.privateUsers).toEqual([])
    expect(draft.tools).toEqual([])
    draft.githubNotifications.allowedUsernames = ["octocat"]
    expect(policyChanges(saved, draft)).toEqual([])
    expect(policyChangeCount(saved, draft)).toBe(0)
  })
  it("ignores username order when a removal is undone", () => {
    const saved = initialPolicy()
    saved.githubNotifications.allowedUsernames = ["octocat", "hubot"]
    const draft = structuredClone(saved)
    draft.githubNotifications.allowedUsernames.reverse()
    expect(policyChanges(saved, draft)).toEqual([])
    expect(policyChangeCount(saved, draft)).toBe(0)
  })
  it.each(selectionCases)(
    "opens the shared $key editor without exposing values",
    ({ key, value, page, selector }) => {
      const saved = initialPolicy()
      const draft = { ...saved, [key]: value }
      const entries = policyChangeEntries(saved, draft)
      expect(entries).toHaveLength(1)
      expect(entries[0]?.targets).toEqual([{ page, selector }])
      expect(JSON.stringify(entries)).not.toContain("sensitive-")
    },
  )
  it("opens the access table for approval, pause, resume and revocation reviews", () => {
    const saved = initialPolicy()
    saved.privateUsers = [42, 43]
    saved.groups = [-100, -200]
    saved.pausedChatIds = [42, -200]
    const draft = { ...saved, privateUsers: [42, 44], pausedChatIds: [-100], groups: [-100, -300] }
    const entries = policyChangeEntries(saved, draft)
    expect(entries.map(({ label }) => label)).toEqual([
      "Private-message access: resume 42",
      "Private-message access: approve 44",
      "Private-message access: revoke 43",
      "Group/channel access: pause -100",
      "Group/channel access: approve -300",
      "Group/channel access: revoke -200",
    ])
    expect(policyChangeCount(saved, draft)).toBe(6)
    for (const { targets } of entries)
      expect(targets).toEqual([{ page: "Chats", selector: "#chat-access-management" }])
  })
  it("routes mixed policy scopes to their own editors without protected configuration", () => {
    const saved = initialPolicy()
    const draft = structuredClone(saved)
    draft.privateUsers = [42]
    draft.tools = ["sensitive-tool"]
    draft.skills = ["sensitive-skill"]
    draft.model = "sensitive-model"
    draft.providers = [provider]
    const entries = policyChangeEntries(saved, draft)
    expect(new Set(entries.flatMap((entry) => entry.targets.map((target) => target.page)))).toEqual(
      new Set(["Chats", "Tool permissions", "Skills", "Model Providers"]),
    )
    expect(JSON.stringify(entries)).not.toContain(provider.baseUrl)
    expect(JSON.stringify(entries)).not.toContain("sensitive-")
  })
})

describe("mcpGateImpacts", () => {
  const current = { revision: 1, applied: 1, status: "applied" }
  const drive = {
    name: "drive",
    observation: { state: "succeeded", revision: 1, completedAt: 1000 } as const,
    tools: ["mcp__Drive__List", "read", "write", "read"],
    enabled: false,
    connection: "not tested",
    env: {},
    headers: {},
  }
  const mcp = [drive, { ...drive, name: "docs", tools: ["read"] }]

  it("reports two permission gains or losses for a single gate edit, regardless of connection state", () => {
    const saved = { ...initialPolicy(), tools: ["read", "mcp__Drive__List", "mcp__drive__other"] }
    const draft = { ...saved, servers: ["drive"] }
    const tools = ["mcp__Drive__List", "read"]
    expect(mcpGateImpacts(saved, draft, mcp, current)).toEqual([
      { server: "drive", allowed: true, tools },
    ])
    expect(mcpGateImpacts(draft, saved, mcp, current)).toEqual([
      { server: "drive", allowed: false, tools },
    ])
    expect(policyChangeCount(saved, draft)).toBe(1)
    expect(policyChanges(saved, draft)).toEqual([
      `Authorized MCP servers: 1 added, 0 removed — ${impact}`,
    ])
  })

  it("compares both permissions when the gate and tool grants change together", () => {
    const saved = { ...initialPolicy(), tools: ["read"] }
    const draft = { ...saved, servers: ["drive"], tools: ["write"] }
    expect(mcpGateImpacts(saved, draft, mcp, current)).toEqual([
      { server: "drive", allowed: true, tools: ["write"] },
    ])
    expect(mcpGateImpacts(draft, saved, mcp, current)).toEqual([
      { server: "drive", allowed: false, tools: ["write"] },
    ])
    expect(policyChangeCount(saved, draft)).toBe(3)
    expect(mcpGateImpacts(draft, { ...draft, tools: ["read"] }, mcp, current)).toEqual([])
  })

  it("distinguishes no effect on known tools from missing inventory without guessing by prefix", () => {
    const saved = { ...initialPolicy(), servers: ["missing"], tools: ["mcp__missing__read"] }
    const draft = { ...saved, servers: ["drive", "empty"] }
    expect(
      mcpGateImpacts(saved, draft, [...mcp, { ...drive, name: "empty", tools: [] }], current),
    ).toEqual([
      { server: "missing", allowed: false, tools: undefined },
      { server: "drive", allowed: true, tools: [] },
      { server: "empty", allowed: true, tools: [] },
    ])
  })

  it("does not infer membership from missing, incomplete or outdated discovery", () => {
    const saved = { ...initialPolicy(), tools: ["read"] }
    const draft = { ...saved, servers: ["drive"] }
    const unknown = [{ server: "drive", allowed: true, tools: undefined }]
    for (const observation of [
      undefined,
      { state: "untested" },
      { state: "checking", revision: 1, startedAt: 1000 },
      { state: "failed", revision: 1, completedAt: 1000, reason: "listing" },
      { ...drive.observation, revision: 2 },
    ] as const) {
      expect(mcpGateImpacts(saved, draft, [{ ...drive, observation }], current)).toEqual(unknown)
    }
    for (const snapshot of [
      { ...current, status: "failed" },
      { ...current, applied: 0 },
      { ...current, revision: 2, applied: 2 },
    ]) {
      expect(mcpGateImpacts(saved, draft, mcp, snapshot)).toEqual(unknown)
    }
  })

  it("counts a shared name once per changed server, even in opposite directions", () => {
    const saved = { ...initialPolicy(), servers: ["docs"], tools: ["read"] }
    const draft = { ...saved, servers: ["drive"] }
    expect(mcpGateImpacts(saved, draft, mcp, current)).toEqual([
      { server: "docs", allowed: false, tools: ["read"] },
      { server: "drive", allowed: true, tools: ["read"] },
    ])
    expect(mcpGateImpacts(saved, saved, mcp, current)).toEqual([])
  })
})

describe("policyChangeCount", () => {
  it("counts model and thinking independently", () => {
    const saved = initialPolicy()
    saved.model = "fixture/old"
    const draft = structuredClone(saved)
    draft.model = "fixture/new"
    draft.thinking = "high"
    expect(policyChangeEntries(saved, draft)).toHaveLength(2)
    expect(policyChangeCount(saved, draft)).toBe(2)
    draft.model = saved.model
    expect(policyChangeCount(saved, draft)).toBe(1)
    draft.thinking = saved.thinking
    expect(policyChangeCount(saved, draft)).toBe(0)
  })
  it("counts list membership edits without treating approval undo order as an edit", () => {
    const saved = initialPolicy()
    saved.tools = ["read", "write"]
    saved.privateUsers = [42, 43]
    const draft = structuredClone(saved)
    draft.tools = ["read", "bash", "edit"]
    expect(policyChangeCount(saved, draft)).toBe(3)
    expect(
      policyChangeCount(saved, withChatAccess(withChatAccess(saved, 42, false), 42, true)),
    ).toBe(0)
  })
  it("does not report a restored permission as a change because its list position moved", () => {
    const saved = initialPolicy()
    saved.tools = ["read", "write"]
    const draft = structuredClone(saved)
    draft.tools = ["write", "read"]
    expect(policyChangeCount(saved, draft)).toBe(0)
    expect(policyChangeEntries(saved, draft)).toEqual([])
  })
  it("counts a pause once per ID and ignores restored list order", () => {
    const saved = initialPolicy()
    saved.privateUsers = [42, 43]
    saved.pausedChatIds = [42, 43]
    const draft = structuredClone(saved)
    draft.pausedChatIds.reverse()
    expect(policyChangeCount(saved, draft)).toBe(0)
    expect(policyChangeEntries(saved, draft)).toEqual([])
    draft.pausedChatIds.pop()
    expect(policyChangeCount(saved, draft)).toBe(1)
    expect(policyChangeCount(draft, saved)).toBe(1)
    expect(policyChangeCount(saved, withChatAccess(saved, 42, false))).toBe(1)
  })
})

describe("policyChanges", () => {
  it("reports no changes for identical policies", () => {
    expect(policyChanges(initialPolicy(), initialPolicy())).toEqual([])
  })
  it("distinguishes approval, revocation, paused approval and shared permission changes", () => {
    const saved = initialPolicy()
    saved.privateUsers = [42]
    const draft = structuredClone(saved)
    draft.privateUsers = [43]
    draft.groups = [-100]
    draft.pausedChatIds = [43]
    draft.tools = ["read"]
    expect(policyChanges(saved, draft)).toEqual([
      "Private-message access: approve and pause 43",
      "Private-message access: revoke 42",
      "Group/channel access: approve -100",
      `Authorized tools: 1 added, 0 removed — ${impact}`,
    ])
    expect(policyChangeCount(saved, draft)).toBe(4)
  })
  it.each(selectionCases)(
    "identifies shared $key changes in either direction without exposing values",
    ({ key, label, value }) => {
      const saved = initialPolicy()
      const draft = { ...saved, [key]: value }
      expect(policyChanges(saved, draft)).toEqual([
        `${label}${Array.isArray(value) ? ": 1 added, 0 removed" : ""} — ${impact}`,
      ])
      expect(policyChanges(draft, saved)).toEqual([
        `${label}${Array.isArray(value) ? ": 0 added, 1 removed" : ""} — ${impact}`,
      ])
      expect(policyChangeCount(saved, draft)).toBe(1)
      expect(policyChangeCount(draft, saved)).toBe(1)
      expect(draft.privateUsers).toEqual([])
      expect(draft.groups).toEqual([])
    },
  )
  it.each(["tools", "skills", "servers", "models"] as const)(
    "tracks additions and removals to the single %s list without exposing names",
    (key) => {
      const saved = initialPolicy()
      saved[key] = ["one", "two", "three"]
      const draft = structuredClone(saved)
      draft[key] = ["three", "four"]
      expect(policyChangeCount(saved, draft)).toBe(3)
      expect(policyChanges(saved, draft)).toEqual([expect.stringContaining("1 added, 2 removed")])
      expect(policyChanges(draft, saved)).toEqual([expect.stringContaining("2 added, 1 removed")])
      draft[key] = []
      expect(policyChangeCount(saved, draft)).toBe(3)
      expect(policyChanges(saved, draft)).toEqual([expect.stringContaining("0 added, 3 removed")])
    },
  )

  it.each([
    ["enabled", "Enabled switch", false],
    ["baseUrl", "Endpoint URL", "https://other-private.example.test/secret"],
    ["api", "API protocol", "openai-responses"],
  ] as const)("names provider %s edits without values", (key, label, value) => {
    const saved = initialPolicy()
    saved.providers = [structuredClone(provider)]
    const draft = structuredClone(saved)
    draft.providers = [{ ...provider, [key]: value }]
    expect(policyChanges(saved, draft)).toEqual([
      `Provider configuration: ${label} — ${providerImpact}`,
    ])
  })

  it.each([
    ["name", "Display name", "Changed sensitive name"],
    ["reasoning", "Reasoning support", true],
    ["image", "Image support", true],
    ["contextWindow", "Context window", 9000],
    ["maxTokens", "Maximum output tokens", 2000],
  ] as const)("names nested provider model %s edits without values", (key, label, value) => {
    const saved = initialPolicy()
    saved.providers = [structuredClone(provider)]
    const draft = structuredClone(saved)
    draft.providers = [{ ...provider, models: [{ ...providerModel, [key]: value }] }]
    expect(policyChanges(saved, draft)).toEqual([
      `Provider configuration: Model definitions (${label}) — ${providerImpact}`,
    ])
  })

  it("identifies added and removed provider and model fields without IDs or endpoints", () => {
    const saved = initialPolicy()
    const draft = structuredClone(saved)
    draft.providers = [structuredClone(provider)]
    const fields =
      "Enabled switch, Endpoint URL, API protocol, Model definitions (Model ID, Display name, Reasoning support, Image support, Context window, Maximum output tokens)"
    expect(policyChanges(saved, draft)).toEqual([
      `Provider configuration: Added provider settings, ${fields} — ${providerImpact}`,
    ])
    expect(policyChanges(draft, saved)).toEqual([
      `Provider configuration: Removed provider settings, ${fields} — ${providerImpact}`,
    ])
    const removedModel = structuredClone(draft)
    removedModel.providers = [{ ...provider, models: [] }]
    expect(policyChanges(draft, removedModel)).toEqual([
      `Provider configuration: Model definitions (Model ID, Display name, Reasoning support, Image support, Context window, Maximum output tokens) — ${providerImpact}`,
    ])
    expect(policyChanges(removedModel, draft)).toEqual(policyChanges(draft, removedModel))
  })

  it("reports an empty provider catalog without claiming entries were reordered", () => {
    const saved = initialPolicy()
    const draft = structuredClone(saved)
    draft.providers = [{ id: "private-provider", enabled: true, models: [] }]
    expect(policyChanges(saved, draft)).toEqual([
      `Provider configuration: Added provider settings, Enabled switch, Model definitions — ${providerImpact}`,
    ])
    expect(policyChanges(draft, saved)).toEqual([
      `Provider configuration: Removed provider settings, Enabled switch, Model definitions — ${providerImpact}`,
    ])
  })

  it("identifies removal of optional provider endpoint and protocol fields", () => {
    const saved = initialPolicy()
    saved.providers = [structuredClone(provider)]
    const draft = structuredClone(saved)
    const changedProvider = structuredClone(provider)
    delete changedProvider.baseUrl
    delete changedProvider.api
    draft.providers = [changedProvider]
    expect(policyChanges(saved, draft)).toEqual([
      `Provider configuration: Endpoint URL, API protocol — ${providerImpact}`,
    ])
  })

  it("identifies provider and model entry order without leaking IDs", () => {
    const saved = initialPolicy()
    const firstProvider = structuredClone(provider)
    firstProvider.models.push({ ...providerModel, id: "another-private-model" })
    const secondProvider = { id: "another-private-provider", enabled: false, models: [] }
    saved.providers = [firstProvider, secondProvider]
    const draft = structuredClone(saved)
    const reversedProvider = structuredClone(firstProvider)
    reversedProvider.models.reverse()
    draft.providers = [secondProvider, reversedProvider]
    expect(policyChanges(saved, draft)).toEqual([
      `Provider configuration: Model definitions (entry order), Provider order — ${providerImpact}`,
    ])
  })

  it("does not count object property order as a field change", () => {
    const saved = initialPolicy()
    saved.providers = [structuredClone(provider)]
    const draft = structuredClone(saved)
    const reordered = Object.fromEntries(Object.entries(provider).reverse()) as ProviderSettings
    reordered.models = [
      Object.fromEntries(Object.entries(providerModel).reverse()) as typeof providerModel,
    ]
    draft.providers = [reordered]
    expect(policyChanges(saved, draft)).toEqual([])
  })

  it("keeps values and unknown credential fields out of all summaries and does not mutate inputs", () => {
    const saved = initialPolicy()
    const draft = structuredClone(saved)
    draft.providers = [
      { ...provider, ...{ apiKey: "private-api-key", password: "private-password" } },
    ]
    draft.tools = ["sensitive-tool"]
    draft.skills = ["sensitive-skill"]
    draft.servers = ["sensitive-server"]
    draft.models = ["sensitive-provider/private-model"]
    draft.model = "sensitive-provider/private-model"
    draft.thinking = "high"
    const before = structuredClone({ saved, draft })
    const changes = policyChanges(saved, draft)
    const text = changes.join(" ")
    expect(changes).toHaveLength(7)
    for (const secret of [
      "sensitive-tool",
      "sensitive-skill",
      "sensitive-server",
      "sensitive-provider",
      "private-provider",
      "private-model",
      "Sensitive model name",
      "private.example.test",
      "https://",
      "user:secret",
      "key=token",
      "private-api-key",
      "private-password",
      "8000",
      "1000",
      "high",
    ])
      expect(text).not.toContain(secret)
    expect({ saved, draft }).toEqual(before)
  })
})

describe("localized policy review", () => {
  afterEach(() => setLocale("en"))

  it.each([
    {
      locale: "zh-TW",
      approval: "私人訊息存取權：核准 7",
      group: "群組／頻道存取權：核准 -7",
      chat: "私人訊息存取權：暫停 42",
      model: "模型 — 套用至所有已啟用的聊天",
      tools: "已授權的工具：新增 1 項、移除 0 項",
      provider: "供應商設定：模型定義（項目順序）",
      username: "GitHub 提及：新增使用者名稱 octocat-unchanged",
      validation: "請輸入有效且非零的 Telegram ID",
    },
    {
      locale: "ja",
      approval: "ダイレクトメッセージのアクセス権：7 を承認",
      group: "グループ／チャンネルのアクセス権：-7 を承認",
      chat: "ダイレクトメッセージのアクセス権：42 を一時停止",
      model: "モデル — すべての有効なチャットに適用",
      tools: "許可されたツール：1 件追加、0 件削除",
      provider: "プロバイダー設定：モデル定義（項目の順序）",
      username: "GitHub メンション：ユーザー名 octocat-unchanged を追加",
      validation: "有効なゼロ以外の Telegram ID を入力してください",
    },
  ] as const)("uses $locale at invocation without changing counts or editor targets", (text) => {
    const saved = initialPolicy()
    saved.privateUsers = [42]
    saved.providers = [{ ...provider, models: [providerModel, { ...providerModel, id: "other" }] }]
    const draft = structuredClone(saved)
    draft.privateUsers = [42, 7]
    draft.groups = [-7]
    draft.githubNotifications.allowedUsernames = ["octocat-unchanged"]
    draft.pausedChatIds = [42]
    draft.model = "sensitive-provider/private-model"
    draft.tools = ["sensitive-tool"]
    draft.providers[0]?.models.reverse()
    const original = structuredClone({ saved, draft })
    const english = policyChangeEntries(saved, draft)
    const count = policyChangeCount(saved, draft)

    setLocale(text.locale)
    const localized = policyChangeEntries(saved, draft)
    expect(localized.map((change) => change.targets)).toEqual(
      english.map((change) => change.targets),
    )
    expect(policyChangeCount(saved, draft)).toBe(count)
    for (const label of [
      text.approval,
      text.group,
      text.chat,
      text.model,
      text.tools,
      text.provider,
      text.username,
    ])
      expect(localized.some((change) => change.label.includes(label))).toBe(true)
    for (const value of [
      "sensitive-tool",
      "sensitive-provider",
      "private-model",
      "private.example.test",
    ])
      expect(JSON.stringify(localized)).not.toContain(value)
    expect(() => withChatAccess(saved, 0, true)).toThrow(text.validation)
    expect(withChatAccess(saved, 7, true)).toEqual({ ...saved, privateUsers: [42, 7] })
    expect({ saved, draft }).toEqual(original)

    setLocale("en")
    expect(policyChangeEntries(saved, draft)).toEqual(english)
  })

  it.each([
    {
      locale: "zh-TW",
      fields: [
        "已授權的工具",
        "已啟用的技能",
        "已授權的 MCP 伺服器",
        "允許的模型",
        "模型",
        "思考層級",
      ],
      added: "新增 1 項、移除 0 項",
      removed: "新增 0 項、移除 1 項",
    },
    {
      locale: "ja",
      fields: [
        "許可されたツール",
        "有効なスキル",
        "許可された MCP サーバー",
        "許可されたモデル",
        "モデル",
        "思考レベル",
      ],
      added: "1 件追加、0 件削除",
      removed: "0 件追加、1 件削除",
    },
  ] as const)("localizes shared fields and list changes in $locale", (text) => {
    const saved = initialPolicy()
    const draft = structuredClone(saved)
    draft.tools = ["private-tool"]
    draft.servers = ["private-server"]
    draft.skills = ["private-skill"]
    draft.models = ["private-model"]
    draft.model = "private-model"
    draft.thinking = "high"
    setLocale(text.locale)
    const forward = policyChanges(saved, draft).join(" ")
    const reset = policyChanges(draft, saved).join(" ")
    for (const field of text.fields) expect(forward).toContain(field)
    expect(forward).toContain(text.added)
    expect(reset).toContain(text.removed)
    expect(forward).not.toContain("private-tool")
    expect(forward).not.toContain("private-model")
    expect(forward).not.toContain("high")
  })
})

describe("withChatAccess", () => {
  it("edits only the intended approval list and leaves existing pauses in place", () => {
    const policy = initialPolicy()
    policy.privateUsers = [42]
    policy.pausedChatIds = [42]
    const draft = withChatAccess(policy, -100, true)
    expect(draft.groups).toEqual([-100])
    expect(draft.privateUsers).toEqual([42])
    expect(draft.pausedChatIds).toEqual([42])
    expect(policy.groups).toEqual([])
    expect(withChatAccess(draft, -100, true)).toEqual(draft)
    expect(withChatAccess(draft, 42, true)).toEqual(draft)
  })
  it.each([42, -100])(
    "revoking %i removes only its own pause without mutating the policy",
    (id) => {
      const policy = initialPolicy()
      policy.privateUsers = [42]
      policy.groups = [-100]
      policy.pausedChatIds = [42, -100]
      const draft = withChatAccess(policy, id, false)
      expect(draft.pausedChatIds).toEqual(id > 0 ? [-100] : [42])
      expect(policy.pausedChatIds).toEqual([42, -100])
      expect(policyChanges(policy, draft)).toEqual([expect.stringContaining(`revoke ${id}`)])
      expect(withChatAccess(draft, id, false)).toEqual(draft)
    },
  )
  it("supports grant, revocation, and undo without counting access-list order as a change", () => {
    const policy = initialPolicy()
    policy.privateUsers = [42, 43]
    const revoked = withChatAccess(policy, 42, false)
    expect(policyChanges(policy, revoked)).toEqual(["Private-message access: revoke 42"])
    expect(policyChanges(policy, withChatAccess(revoked, 42, true))).toEqual([])
  })
  it("rejects invalid IDs instead of editing another access scope", () => {
    for (const id of [0, Number.NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => withChatAccess(initialPolicy(), id, true)).toThrow("valid, non-zero Telegram ID")
    }
  })
})
