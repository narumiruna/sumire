# Chat access table

**Chats** manages access only. Use one semantic table on desktop and narrow
screens. Its columns are name with full Telegram ID, type, access status, and
actions. Identify headers with `scope`. On narrow screens, stack the actions
below the chat details and keep the full ID visible without horizontal scrolling. Do not substitute cards or a detail editor.

Build the rows from approved private users, groups, and channels, including
paused chats and pending access changes. Deduplicate and sort by numeric ID.
The directory supplies names and types, never authorization. Fetch up to ten
100-record pages. Keep ID-only rows usable when metadata is missing or a read
fails, and offer retry. Search by name or complete ID before paging the
filtered rows in groups of 20.

## Visual validation

Check narrow and wide layouts with synthetic API responses, never production
chat data. Test the empty list, an unnamed ID, a failed metadata page and retry,
a match beyond the first 20 rows, and keyboard use in all three languages.

## Interaction and safety

- Put a labelled ID input above the table. **Review approval** stages one ID
  and opens policy review. Each row has pause or resume, revoke, and undo
  actions as applicable. Include the full ID in each action's accessible name.
- Keep keyboard focus visible and announce changes without moving focus
  unnecessarily. Show saved and draft access separately. Access is not proof
  of a working model. Changes use **Review and save changes**, not row writes.
- A saved revocation removes the row and any pause marker, not the directory
  record or conversation history. A separate `/allow` confirmation must warn
  before resuming a paused chat.
- Route old chat settings links to this table. Keep message inspection in
  **Conversation logs** and administrative records in **Audit log**. See the
  [operator guide](../webui.md#manage-chat-access).

## Verification

```sh
npm run format:check
npm run lint
npm run typecheck
npm run build
npm test --workspaces --if-present -- --maxWorkers=2 --testTimeout=20000
npm run test:browser --workspace @narumitw/sumire-admin -- --workers=2
```

The results below predate the access table and do not verify the current UI.

All 3,270 workspace unit tests passed with bounded concurrency and a 20s per-test
limit. The default 5s test limit timed out on unrelated filesystem-heavy bot tests
in this environment; no backend timeout policy or test assertions were changed.

Browser regression suites ran in groups covering directory, access, and workspace
state; settings; keyboard navigation; usability; and responsive layouts. One
unbounded full-suite run exceeded the environment's 15-minute execution limit,
so that run did not establish a full-suite pass. Stale layout assertions found in
that run were updated and retested in the focused groups.
