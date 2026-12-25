import { initialPolicy } from "@narumitw/sumire-policy"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it } from "vitest"
import {
  GithubNotifications,
  mentionAuthorError,
  mentionBlockers,
  mentionConnection,
} from "./github-notifications.js"
import { setLocale } from "./i18n.js"

function render(usernames: string[] = [], savedUsernames = usernames) {
  const policy = initialPolicy()
  policy.githubNotifications.allowedUsernames = usernames
  const saved = initialPolicy()
  saved.githubNotifications.allowedUsernames = savedUsernames
  return renderToStaticMarkup(
    createElement(GithubNotifications, {
      policy,
      saved,
      disabled: false,
      onChange: () => {},
      onPending: () => {},
      onNavigate: () => {},
    }),
  )
}

afterEach(() => setLocale("en"))

describe("GitHub mention administration", () => {
  it.each([
    ["zh-TW", "提及作者允許清單", "移除使用者名稱 new-author", "此 GitHub 使用者名稱已獲允許。"],
    [
      "ja",
      "メンション投稿者許可リスト",
      "ユーザー名 new-author を削除",
      "この GitHub ユーザー名はすでに許可されています。",
    ],
  ] as const)(
    "localizes %s presentation without changing account identifiers",
    (locale, heading, label, duplicate) => {
      setLocale(locale)
      const html = render(["new-author"], [])
      expect(html).toContain(heading)
      expect(html).toContain(`aria-label="${label}"`)
      expect(html).toContain("GH_TOKEN")
      expect(html).not.toContain("Mention author allowlist")
      expect(mentionAuthorError("NEW-AUTHOR", ["new-author"])).toBe(duplicate)
    },
  )
  it.each([
    "",
    "-cat",
    "cat-",
    "two--hyphens",
    "@someone",
    "cat.name",
    "cat_name",
    "two words",
    "猫",
    "a".repeat(40),
  ])("rejects invalid GitHub username %s before staging", (value) => {
    expect(mentionAuthorError(value, [])).toContain("Enter a GitHub username")
  })
  it("accepts valid usernames and checks case-insensitive duplicates and capacity", () => {
    expect(mentionAuthorError(" OctoCat ", [])).toBe("")
    expect(mentionAuthorError("a-1", [])).toBe("")
    expect(mentionAuthorError("9", [])).toBe("")
    expect(mentionAuthorError("a".repeat(39), [])).toBe("")
    expect(mentionAuthorError("OCTOCAT", ["octocat"])).toContain("already")
    expect(
      mentionAuthorError(
        "new-author",
        Array.from({ length: 1000 }, (_, index) => `user-${index}`),
      ),
    ).toContain("limit is 1,000")
  })
  it("explains GitHub replies, empty-list denial, token identity, and independent host trust", () => {
    const html = render()
    expect(html.match(/Automatic replies disabled: no saved authors\./g)).toHaveLength(1)
    expect(html).toContain("GH_TOKEN determines which GitHub account Sumire uses.")
    expect(html).toContain(
      "Only listed authors can trigger replies by mentioning the connected GitHub account.",
    )
    expect(html).toContain(
      "Chats with bash access can use the GitHub account regardless of this list. Native bash receives the token; just_bash does not.",
    )
    expect(html).not.toContain("Manage chat access")
    expect(html).not.toContain("Manage tool permissions")
    expect(html).not.toContain("read_github_notifications")
    expect(html).not.toContain("GITHUB_NOTIFICATIONS_ALLOWED_USER_IDS")
  })
  it("reports saved policy, local application, and unmeasured health before the author editor", () => {
    const html = render(["pending"], [])
    expect(html).toContain("Automatic replies disabled: no saved authors.")
    expect(html).toContain("Unsaved; saved policy still applies")
    expect(html).toContain("Remote verification and worker status: unavailable")
    expect(html.indexOf("GitHub mentions status")).toBeLessThan(
      html.indexOf("Mention author allowlist"),
    )
  })
  it("strips flow codes, raw failures, and credentials from mention metadata", () => {
    const connection = mentionConnection({
      revision: 3,
      applied: 2,
      status: "failed",
      secretStatus: "ready",
      mode: "oauth",
      reconnectRequired: false,
      account: { id: 7, login: "fixture-user" },
      flow: { userCode: "NEVER-RETAIN", token: "synthetic-secret" },
      accessToken: "synthetic-secret",
      error: "synthetic-secret",
    })
    expect(connection.account?.login).toBe("fixture-user")
    expect(connection.flow).toBeUndefined()
    expect(JSON.stringify(connection)).not.toMatch(/NEVER|synthetic-secret/)
    expect(mentionBlockers(initialPolicy(), connection, connection)).toEqual([
      "github.blockerEmpty",
      "github.blockerModel",
      "github.blockerApplicationFailed",
    ])
  })
  it("does not claim remote readiness when known local blockers are absent", () => {
    const saved = initialPolicy()
    saved.githubNotifications.allowedUsernames = ["octocat"]
    saved.models = ["fixture/model"]
    saved.model = "fixture/model"
    const connection = mentionConnection({
      revision: 1,
      applied: 1,
      status: "applied",
      secretStatus: "ready",
      mode: "manual",
      reconnectRequired: false,
    })
    expect(mentionBlockers(saved, connection, connection)).toEqual(["github.blockerModel"])
    saved.providers = [{ id: "fixture", enabled: true, models: [] }]
    expect(mentionBlockers(saved, connection, connection)).toEqual([])
    saved.models = []
    expect(mentionBlockers(saved, connection, connection)).toContain("github.blockerModel")
    saved.models = [saved.model]
    saved.providers = [{ id: "fixture", enabled: false, models: [] }]
    expect(mentionBlockers(saved, connection, connection)).toContain("github.blockerModel")
    expect(mentionBlockers(saved)).toContain("github.blockerCredentialUnknown")
    expect(mentionBlockers(saved)).toContain("github.blockerApplicationUnknown")
  })
  it("distinguishes staged additions and removals from saved authors", () => {
    const html = render(["octocat", "new-author"], ["octocat", "old-author"])
    expect(html).toContain("2 allowed usernames")
    expect(html).toContain("Pending addition")
    expect(html).toContain("Pending removal")
    expect(html).toContain('aria-label="Remove username new-author"')
    expect(html).toContain('aria-label="Restore username old-author"')
    expect(html).toContain("Saved")
  })
})
