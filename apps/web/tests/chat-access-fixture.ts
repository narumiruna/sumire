import type { Chat } from "@narumitw/sumire-contracts"
import { initialPolicy, type Policy } from "@narumitw/sumire-policy"
import { expect, type Page } from "@playwright/test"
import { inventory } from "./admin-fixture.js"

const observed: Chat[] = [
  { id: 42, name: "Alice", type: "private" },
  { id: 43, name: "Unapproved user", type: "private" },
  { id: -100, name: "Group with a long name 中文測試群組 日本語 ".repeat(5), type: "supergroup" },
  { id: -101, name: "News", type: "channel" },
]

/** The access list and directory are independent. Only explicit settings saves can write. */
export async function chatAccessFixture(
  page: Page,
  options: {
    policy?: Policy
    chats?: Chat[]
    href?: string
  } = {},
) {
  const policy = options.policy ?? {
    ...initialPolicy(),
    tools: ["read_url_content"],
    model: "fixture/test",
    models: ["fixture/test"],
    privateUsers: [42],
    groups: [-100, -101],
    pausedChatIds: [-101],
  }
  const chats = options.chats ?? observed
  let snapshot = { revision: 1, applied: 1, status: "applied", policy }
  const writes: { method: string; path: string; body: unknown }[] = []
  const directoryReads: string[] = []
  await page.route("**/api/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() !== "GET") {
      const body = request.postDataJSON()
      writes.push({ method: request.method(), path: url.pathname, body })
      expect(request.method()).toBe("PUT")
      expect(url.pathname).toBe("/api/settings")
      expect(body.revision).toBe(snapshot.revision)
      snapshot = {
        revision: snapshot.revision + 1,
        applied: snapshot.revision + 1,
        status: "applied",
        policy: body.policy,
      }
      await route.fulfill({ json: snapshot })
      return
    }
    if (url.pathname === "/api/chats") {
      directoryReads.push(url.search)
      const offset = Number(url.searchParams.get("offset"))
      await route.fulfill({ json: chats.slice(offset, offset + 100) })
      return
    }
    const responses: Record<string, unknown> = {
      "/api/session": { csrf: "test-only", actor: "42" },
      "/api/settings": snapshot,
      "/api/inventory": inventory,
      "/api/runtime-config": {
        revision: 1,
        applied: 1,
        status: "applied",
        secretStatus: "ready",
        entries: [],
      },
      "/api/audit": [],
      "/api/imports": [],
    }
    await route.fulfill({ json: responses[url.pathname] ?? {} })
  })
  await page.goto(options.href ?? "/")
  const table = page.getByRole("table")
  await expect(table).toHaveCount(1)
  await expect(table).toBeVisible()
  return { table, writes, directoryReads, policy: () => snapshot.policy }
}
