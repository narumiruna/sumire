# Shared administration design

This design extends the approved chat-management design and three follow-up
concepts to all ten administration destinations. Interface text supports English,
Traditional Chinese, and Japanese. Labels and accessible names follow the selected
language. URL identifiers and policy values stay stable. External data stays
literal.
See [interface language selection](../admin-webui.md#interface-language).

## Shared presentation

- Off-white `#fafaf9`, forest-green `#24553e`, neutral borders, white 12px cards.
- 30px page headings (28px at viewport widths of 360px or less), 20px primary
  card headings, and 16px fields and body text. Secondary metadata can remain
  14px. Native permission checkbox semantics and role-specific conversation
  colors are retained.
- All pages share a compact mobile header with the menu, brand, and account
  controls. Desktop keeps the navigation sidebar. At narrow widths, the Sections
  menu contains the language selector. Form controls and primary actions retain
  their touch targets.
- Applied revision metadata is collapsed below the editor. Unsaved edits still
  use the fixed changes bar. Failed, waiting, busy, and uncertain outcomes remain
  visible.
- The provider directory has its own search and local credential status filters.
  Catalog search in Add provider remains separate. The interface never displays
  credentials or treats local configuration as proof of a successful remote test.
- Scope controls, security warnings, explicit policy review/save, credential
  dialogs, MCP connection saves, retry/recovery and destructive confirmations
  retain their original behavior. No changes to backend permissions or transport.

## Coverage

| Destination | Presentation |
| --- | --- |
| Chats | Existing readable directory cards and access disclosure |
| Conversation logs | Shared frame, readable content and higher-contrast metadata |
| Shared defaults | Model, tool, skill and server summary cards |
| Providers and models | Search, status segments and provider cards; existing editors |
| Tool permissions | Scope segments and expandable source cards; policy limits retained |
| Skills | Readable instruction cards and explicit global/default selections |
| MCP servers | Connection cards and the existing guided/advanced editors |
| Secrets and variables | Runtime-value cards; write-only secrets and public-value warnings |
| GitHub mentions | Account/readiness and author-policy cards; security warnings retained |
| Audit | Record cards, filters, pagination and import history |

The signed-out screen, variables tab, provider detail, connection editor and policy
review dialog were also captured during acceptance checks.

## Local screenshot acceptance

`apps/web/tests/admin-design-fixture.ts` intercepts every API request using
synthetic policy, inventory, chat, audit, and runtime metadata. Conversation reads
fall back to the existing intercepted Durable fixture. The tests use no production
API and verify that browsing and filtering do not change data.

```sh
npm run test:browser --workspace @narumitw/sumire-admin -- tests/admin-design.spec.ts --workers=3
```

The spec produces 60 local captures: all ten pages at 320, 390, 768 and 1440px,
plus a 640px viewport at 200% CSS zoom; eight expanded-editor/dialog captures;
and two signed-out screens. The spec waits for asynchronous metadata before each
capture. Checks cover the shared palette and typography, contrast, collapsed
revision metadata in the clean state, horizontal reflow, and the horizontal bounds
of visible controls. Visual inspection covered mobile and desktop captures,
including expanded editors and the review flow.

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

- The full browser suite passed: 700 tests in one execution. After the final
  desktop MCP card spacing refinement, the 30-test design/MCP/task/defaults
  acceptance group also passed.
- All 3,276 workspace unit tests passed with two workers and a 20s per-test limit,
  including 440 administration unit tests.
- The required plain root `npm test` did not pass: eight bot tests failed in this
  environment with default concurrency and a 5s per-test limit. The bounded rerun
  passed every workspace without changes to backend code, assertions, or timeout
  configuration.
