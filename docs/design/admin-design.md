# Shared administration design

The administration pages share the [chat access design](chat-management.md)
and a single bot policy. Interface text supports English,
Traditional Chinese, and Japanese. Labels and accessible names follow the selected
language. URL identifiers and policy values stay stable. External data stays
literal.
See [interface language selection](../webui.md#interface-language).

## Shared presentation

- Use the shared off-white and forest-green palette. Retain native permission
  checkbox semantics and role-specific conversation colors.
- All pages share a compact mobile header with the menu, brand, and account
  controls. Desktop shows sidebar labels unless the administrator saved a compact layout. At narrow widths, the Sections
  menu contains the language selector. Form controls and primary actions retain
  their touch targets.
- Applied revision metadata is collapsed below the editor. Policy drafts use the
  fixed changes bar. Secret and variable draft actions stay in their form. Failed, waiting, busy, and uncertain outcomes remain
  visible.
- The provider directory has its own search and local credential status filters.
  Show matching catalog entries separately from managed results. **Add provider**
  still searches the full catalog. The interface never displays
  credentials or treats local configuration as proof of a successful remote test.
- Explain that changes to the model, thinking level, tools, skills, and server
  permissions affect every approved, unpaused Telegram chat. Show the saved
  state separately from draft changes. Chat access is not model readiness.
- Keep one policy review and confirmation across pages. Credentials, runtime
  values, MCP connection saves, and authenticated `/allow` confirmations stay
  separate. Keep security warnings, conflict recovery, and application retry.
- Legacy Defaults links lead to Providers & models. Old chat settings links
  lead to the access table, not a second editor.

## Tool permissions

Use the pale mint garden header and the same navigation and changes bar as
the other editors. The source directory uses pressed buttons, check marks and
tool counts. Its icon-only toggle reports the selection when the directory
is hidden. On narrow screens, open the directory above the results. Restore
the scroll position if the source set did not change.

Keep the shared scope, search and status controls visible while scrolling.
Use one checkbox styled as a switch per permission. Show the exact inventory
name, permission status and any pending edit. Source selection and group
expansion must not change the policy. Preview group additions before staging
permissions. In the shared review, list the effects
of each changed MCP gate separately from the edits that will be saved.
Only use successful discovery results from the current applied revision.
Distinguish unavailable inventory from a known empty result. Do not run a
connection test during review or recovery.

## Coverage

| Destination | Presentation |
| --- | --- |
| Chats | One searchable access table with full IDs, type, saved/draft access, and row actions |
| Conversation logs | Shared frame, readable content and higher-contrast metadata |
| Providers & models | Provider search and details, one allowed-model list, bot model and thinking level |
| Tool permissions | Shared tool and server permissions grouped by source, with blocked server gates identified |
| Skills | One enable control per skill; installation instructions remain separate |
| MCP servers | Connection cards and the existing guided/advanced editors |
| Secrets and variables | Runtime-value cards; write-only secrets and public-value warnings |
| GitHub mentions | Account/readiness and author-policy cards; security warnings retained |
| Audit | Record cards, filters, pagination and import history |

Include the signed-out screen, variables tab, provider detail, connection editor,
and policy review dialog in visual checks.

## Local screenshot acceptance

The directory tests in `apps/web/tests/tool-permissions.spec.ts` use 40 tool
names and 12 sources. They cover desktop, 820, 390 and 320 px layouts.
`apps/web/tests/admin-design-fixture.ts` intercepts every API request using
synthetic policy, inventory, chat, audit, and runtime metadata. Conversation reads
fall back to the existing intercepted Durable fixture. The tests use no production
API and verify that browsing and filtering do not change data.

```sh
npm run test:browser --workspace @narumitw/sumire-admin -- tests/admin-design.spec.ts tests/tool-permissions.spec.ts --workers=3
```

Inspect mobile and desktop captures, including expanded editors, the access table,
and the review flow.

Images are written only to ignored `apps/web/test-results/` or local `/tmp/`
review directories. No screenshots, image links or generated image files are
included in the commit or PR description.

## Verification

```sh
npm run format:check
npm run lint
npm run typecheck
npm run build
npm test --workspaces --if-present -- --maxWorkers=2 --testTimeout=20000
npm run test:browser --workspace @narumitw/sumire-admin -- --workers=3 --timeout=20000
```

Historical results below predate the shared bot policy and do not verify the current UI.

- The full browser suite passed: 700 tests in one execution. After the final
  desktop MCP card spacing refinement, the 30-test design/MCP/task/defaults
  acceptance group also passed.
- All 3,276 workspace unit tests passed with two workers and a 20s per-test limit,
  including 440 administration unit tests.
- The required plain root `npm test` did not pass: eight bot tests failed in this
  environment with default concurrency and a 5s per-test limit. The bounded rerun
  passed every workspace without changes to backend code, assertions, or timeout
  configuration.
