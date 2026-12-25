# A13: implement the Tool permissions view

Created: 2026-12-25
Updated: 2026-12-25

## Goal

Let administrators select several sources, narrow the list, and review the
effect of a permission change across all active chats. A13 is the mint-green
layout with a collapsible source directory. The directory filters the view.
It never grants access.

This plan tracks the WebUI implementation. Keep the
[shared administration design](admin-design.md) and the existing
[Tool permissions contract](../webui.md#tool-permissions) unless noted below.

## Boundaries

- Keep the current inventory, policy API, audit, revision checks and application
  flow. Do not add a second save bar, confirmation dialog or permission store.
  Do not copy the prototype's proposal controls, sample counts or simulated save.
- Use the exact tool names supplied by the backend. The intended native catalog
  has separate `read`, `write`, `edit`, `bash` (host) and `just-bash` (offline)
  rows. The current native backend instead maps coding permissions to
  `native_*` and uses `native_bash` for offline execution. Do not strip prefixes,
  invent grants or present that permission as host access.
- The layout can ship against today's catalog. The new native catalog requires
  a separate backend change. It must not turn an old offline grant or a QEMU
  `bash` grant into native host access. Keep Telegram `/bash` offline. See
  [permission mapping](../../apps/bot/src/agent/pi-session-factory.ts) and
  [command dispatch](../../apps/bot/src/telegram/bash.ts). This plan does not
  authorize shell execution changes or a policy migration.

## Architecture

[ToolPermissions](../../apps/web/src/tool-permissions.tsx) owns view state.
Keep source IDs, query, status, directory visibility and group expansion
independent. Only explicit permission edits update the shared draft in
[main.tsx](../../apps/web/src/main.tsx).

```mermaid
flowchart LR
  I[Inventory plus saved and draft names] --> G[Groups by stable source ID]
  G --> V[Source selection then search and status]
  V --> R[Visible rows]
  R -->|Explicit permission edits only| D[Shared policy draft]
  D --> P[Existing policy review]
  S[Saved policy] --> P
  G -->|All known MCP pairs| P
```

## Plan

### 1. Establish the data and interaction contract

- [x] Pass a synthetic inventory to [the browser test setup](../../apps/web/tests/tool-permissions.spec.ts)
  with 40 distinct tools across 12 sources, including nine MCP servers. Keep
  server rows separate from the tool count. Include `docs`, `github` and
  `drive`; exercise empty servers, unknown names and duplicate names in
  separate cases. Verify that browsing sends no policy writes or MCP probes.
- [x] Compose the existing group builders and `permissionMatches` with a set
  of group IDs. An empty set means all sources. Match the query **and** status
  within the selected groups. Preserve the selection when typing, clearing,
  changing status or recovering from zero matches. Test selecting `docs` and
  `github`, searching for `search`, clearing it and filtering by blocked status.
  A matching tool from `drive` must stay hidden. **All sources** or deselecting
  the last source restores the full scope.
- [x] Keep the directory available even when a filter hides every row.
  Use inventory metadata, not translated labels or name prefixes. Count each
  tool name once in totals. Verify that duplicate rows share a grant but
  retain their own server gates, and that a saved, missing server is editable.

### 2. Build the responsive view

- [x] Adapt the permission area in [styles.css](../../apps/web/src/styles.css)
  and [admin-design.css](../../apps/web/src/admin-design.css). Keep the admin
  navigation, shared-scope notice, trust warning and fixed changes bar. Reuse
  the [garden branch](../../apps/web/src/assets/garden-branch.svg) on pale
  mint. Align the directory and first group headings. Target 56 px for a
  single-line desktop row; let long names and descriptions wrap. Keep the
  search and status controls available while scrolling. Check that sticky
  controls never cover a focused row.
- [x] Add a borderless multi-select directory with source counts, a check
  mark and a mint selection background. Use a **38 × 38 px light, icon-only**
  desktop button in both states. Supply a localized tooltip, accessible name,
  `aria-controls` and `aria-expanded`. Collapsing must reclaim the full list
  width. Show a dot only when collapsed with a source restriction; announce
  the selected count without relying on color. Test Space and Enter in both
  states, with and without a restriction.
- [x] Use an in-flow source picker when the content area cannot fit two
  columns. Show the selected source or count. Record the list position and
  source set before opening. Closing with the same set restores the position
  and trigger focus; a different set reveals the first result or empty state.
  Test both close actions midway through `drive`, including a selection
  changed and then reverted.
- [x] Preserve per-administrator expansion preferences, Expand all, Collapse
  all and the storage-unavailable fallback. Reveal selected groups without
  overwriting saved expansion just by filtering. Verify that **Review server**
  exposes and focuses the correct gate, and clearing filters restores the
  previous expansion.
- [x] Render a consistent row per source entry: exact name, status, pending
  change and one switch-style control with existing checkbox semantics. Use
  available capability details or localized built-in descriptions. Verify
  that an unknown name works without a description. Keep manual exact-name
  approval and capability diagnostics.
- [x] Give **Clear group** less visual weight than **Allow group** without
  reducing its hit area. Enable batch edits only for complete, expanded groups,
  including their gates. Hide batch actions while search or status is active.
  Test both actions, unrelated grants and all four shell combinations with a
  synthetic two-shell inventory. No shell section, mode selector or special
  confirmation.

### 3. Review the actual effect of an MCP gate

- [x] For each changed server, compare `server granted AND tool granted` in
  saved and draft policy for each known (server, tool) pair. Use the full
  inventory, not visible rows. Unit-test gains, losses, no change, simultaneous
  tool edits and a name shared by two servers. Do not infer membership for
  missing inventory or claim that a permitted server is connected.
- [x] Pass these results alongside the existing policy entries to
  [SaveStatus](../../apps/web/src/save-status.tsx). List affected names by
  server and direction, without adding synthetic edits to the change count
  or save payload. With two tools already granted behind a denied `drive`
  gate, enabling only the gate must show **one edit, two newly permitted
  tools** even under a different filter. Verify the reverse after saving,
  cancellation, discard, conflict recovery and review from another page.

### 4. Verify and document

- [x] Localize controls, status text and review explanations in English,
  Traditional Chinese and Japanese. Check accessible names and literal tool
  IDs in each locale. Update the [WebUI guide](../webui.md#tool-permissions)
  and the shared design notes with source filtering and MCP review behavior.
- [x] Capture matched desktop and mobile views using synthetic data only.
  At 1440 × 900, verify the 12 sources fit without scrolling, the first
  headings align, and collapsing the directory widens the list. At 820,
  390 and 320 px, check wrapping, scroll restoration and
  focus with the changes bar visible. Keep captures local. Include legacy
  links, hidden pending edits and a blocked tool in the browser tests.
- [x] Add a changeset for `@narumitw/sumire` only in the product change.
  Verify that the implementation does not require a new environment
  variable, schema change or backend grant.

## Implementation evidence

- The synthetic directory fixture has 40 distinct names, 12 sources and nine
  gates. The browser tests check scoped search, independent shell rows, hidden
  edits, group operations, keyboard controls and language changes.
- Local captures at 1440 × 900 show two complete rows before and ten after.
  The first group and directory headings align within 2 px. All sources fit.
  At 820, 390 and 320 px, both picker close actions restore focus and the
  original scroll offset when the source set is unchanged.
- The policy tests cover the effective permission comparison. The browser
  tests check one gate edit with two effects, cancellation, saving, revocation,
  discard and [revision recovery](../../apps/web/tests/mcp-gate-recovery.spec.ts).
  The change requires no backend, environment or schema update.

## Completion Checklist

Run from the repository root on the implementation commit:

- [ ] `npm test --workspace @narumitw/sumire-admin -- src/tool-permissions.test.ts src/policy-changes.test.ts`
  passes with scoped filtering, unchanged policy counts and gate impact cases.
- [ ] `npm run test:browser --workspace @narumitw/sumire-admin -- tests/tool-permissions.spec.ts tests/admin-design.spec.ts tests/i18n.spec.ts`
  passes with the interaction and layout checks above.
- [ ] `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm test`
  and `npm run build` all pass. Record the tested commit and any unverified
  behavior in the implementation PR.
