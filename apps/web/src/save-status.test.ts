import { initialPolicy } from "@narumitw/sumire-policy"
import { type ComponentProps, createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { Snapshot } from "./api.js"
import { pendingEditors } from "./navigation.js"
import { SaveStatus } from "./save-status.js"

type Props = ComponentProps<typeof SaveStatus>
function render(props: Partial<Props> = {}, snapshot: Partial<Snapshot> = {}) {
  return renderToStaticMarkup(
    createElement(SaveStatus, {
      snapshot: {
        revision: 5,
        applied: 5,
        status: "applied",
        policy: initialPolicy(),
        epoch: 1,
        ...snapshot,
      },
      entries: [],
      changeCount: 0,
      unfinished: [],
      reviewOpen: false,
      onReviewOpenChange: () => {},
      openEditor: () => {},
      dirty: false,
      busy: false,
      localPending: false,
      mcpDirty: false,
      providerPending: false,
      navigate: () => {},
      apply: () => {},
      retry: () => {},
      discard: () => {},
      ...props,
    }),
  )
}

describe("SaveStatus", () => {
  it("keeps a clean applied state compact", () => {
    const html = render()
    expect(html).toContain('data-compact="true"')
    expect(html).toContain("Settings saved and applied.")
    expect(html).toContain("Revision details")
    expect(html).not.toContain("<button")
    expect(html).not.toContain("save-scopes")
  })
  it("folds saved metadata across pages without hiding actionable states", () => {
    const html = render({ quiet: true })
    expect(html).toContain('id="saved-settings-details"')
    expect(html).toContain("Save and revision information")
    expect(html).not.toContain('class="saved-settings-details" open')
    const pending = render({ quiet: true, dirty: true })
    expect(pending).toContain('id="saved-settings-details"')
    expect(pending).toContain('data-compact="false"')
    expect(pending).toContain('data-folded="true"')
    expect(pending).toContain('class="changes-bar"')
    expect(pending).toContain("Review and save changes")
    expect(render({ quiet: true }, { status: "failed" })).toContain("Retry application")
  })
  it.each([{ localPending: true }, { mcpDirty: true }, { providerPending: true }])(
    "keeps editor-draft warnings visible while folding previously applied metadata: %j",
    (draft) => {
      const html = render({ quiet: true, ...draft })
      expect(html).toContain('data-folded="true"')
      expect(html).toContain('data-compact="false"')
      expect(html).toContain('aria-label="Pending changes"')
      expect(html).toContain("Unsubmitted editor draft")
      expect(html).toContain('id="saved-settings-details"')
    },
  )
  it("keeps runtime-only drafts out of the floating bar while still blocking retry", () => {
    const html = render({ quiet: true, runtimePending: true }, { status: "failed" })
    expect(html).not.toContain('class="changes-bar"')
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Retry application<\/button>/)
  })
  it("never folds failed, waiting, busy or uncertain saved outcomes", () => {
    for (const status of ["failed", "pending", "unknown"] as const) {
      const html = render({ quiet: true }, { status })
      expect(html).toContain('data-folded="false"')
      expect(html).not.toContain('id="saved-settings-details"')
      expect(html).toContain("Retry application")
    }
    expect(render({ quiet: true, busy: true })).toContain('data-folded="false"')
    expect(render({ quiet: true, recover: () => {} })).toContain('data-folded="false"')
  })
  it.each([
    { dirty: true },
    { mcpDirty: true },
    { providerPending: true },
    { runtimePending: true },
    { localPending: true },
    { busy: true },
  ])("does not compact when attention is required: %j", (props) => {
    expect(render(props)).toContain('data-compact="false"')
  })
  it.each([
    ["pending", 5, 4],
    ["applied", 5, 4],
    ["applied", 4, 5],
    ["pending", 5, 5],
    ["unknown", 5, 5],
    ["failed", 5, 5],
    ["failed", 5, 4],
  ] as const)(
    "requires applied status and matching revisions: %s/%i/%i",
    (status, revision, applied) => {
      const html = render({}, { status, revision, applied })
      expect(html).toContain('data-compact="false"')
      expect(html).toContain(
        status === "failed"
          ? "Saved, but application failed. Retry application."
          : "Saved changes are waiting to apply.",
      )
      expect(html).toMatch(/<button(?![^>]*disabled=)[^>]*>Retry application<\/button>/)
      expect(html).not.toContain("Review and save changes</button>")
    },
  )
  it("shows only affected scopes and identifies the unfinished input", () => {
    const html = render({ localPending: true, unfinished: [pendingEditors.access] })
    expect(html).toContain("Continue editing: Chat access — Telegram ID to approve")
    expect(html).not.toContain("Review and save changes")
    expect(html).not.toContain("MCP: Unsaved configuration")
    expect(html).not.toContain("Provider: Unsaved selection or authentication")
    expect(html).not.toContain("Settings saved and applied.")
  })
  it("has one policy review entry point while preserving separate save scopes", () => {
    const html = render({
      dirty: true,
      changeCount: 1,
      entries: [
        {
          label: "Authorized tools",
          targets: [{ page: "Tool permissions", selector: "#default-tool-permissions" }],
        },
      ],
      localPending: true,
      unfinished: [pendingEditors.secret],
      mcpDirty: true,
      providerPending: true,
    })
    expect(html).toContain("1 unsaved change")
    expect(html.split("Review and save changes")).toHaveLength(2)
    expect(html).not.toContain("Review pending policy changes")
    expect(html).not.toContain("Policy: 1 change")
    expect(html).toContain("MCP: Unsaved configuration")
    expect(html).toContain("Provider: Unsaved selection or authentication")
    expect(html).toContain("Discard settings changes</button>")
  })
  it("groups access edits together and names the shared model editor once", () => {
    const html = render({
      dirty: true,
      changeCount: 3,
      entries: [
        { label: "Pause", targets: [{ page: "Chats", selector: "#chat-access-management" }] },
        { label: "Resume", targets: [{ page: "Chats", selector: "#chat-access-management" }] },
        {
          label: "Model",
          targets: [{ page: "Model Providers", selector: "#bot-model-selection" }],
        },
      ],
    })
    expect(html).toContain("Policy transaction: Chats · Providers &amp; models.")
    expect(html).not.toContain("Shared defaults")
  })
  it("names the policy transaction separately from runtime-value drafts", () => {
    const html = render({
      dirty: true,
      runtimePending: true,
      entries: [
        {
          label: "Shared tools",
          targets: [{ page: "Tool permissions", selector: "#default-tool-permissions" }],
        },
      ],
    })
    expect(html).toContain("Policy transaction: Tool permissions")
    expect(html).toContain("All staged policy edits are saved together")
    expect(html).toContain("Runtime values: Separate editor draft or operation")
    expect(html).toContain("Saved configuration")
    expect(html).not.toContain("Settings saved and applied.")
  })
  it("retains pending-input guards on review and application retry", () => {
    expect(render({ dirty: true, localPending: true })).toMatch(
      /<button(?=[^>]*disabled=)[^>]*>Review and save changes<\/button>/,
    )
    expect(render({ localPending: true }, { status: "failed" })).toMatch(
      /<button(?=[^>]*disabled=)[^>]*>Retry application<\/button>/,
    )
  })
  it("does not imply that an unknown save outcome was discarded or applied", () => {
    const html = render({ recover: () => {}, dirty: false }, { status: "failed" })
    expect(html).toContain('data-compact="false"')
    expect(html).toContain('data-saved="false"')
    expect(html).toContain("Save attempt needs review. Last confirmed revision shown.")
    expect(html).toContain("Load latest and review draft")
    expect(html).not.toContain("Settings saved and applied.")
    expect(html).toMatch(/<button(?=[^>]*disabled=)[^>]*>Retry application<\/button>/)
    expect(render({ recover: () => {}, dirty: true })).toMatch(
      /<button(?=[^>]*disabled=)[^>]*>Review and save changes<\/button>/,
    )
  })

  it("blocks review and application actions while busy", () => {
    const html = render({ dirty: true, busy: true }, { status: "failed" })
    for (const label of [
      "Review and save changes",
      "Retry application",
      "Discard settings changes",
    ]) {
      expect(html).toMatch(new RegExp(`<button(?=[^>]*disabled=)[^>]*>${label}</button>`))
    }
  })
})
