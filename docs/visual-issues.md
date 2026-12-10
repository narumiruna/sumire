# Visual feedback / Issues — collection and analysis

## Delivered collection scope

- An authenticated global lower-left feedback entry opens screenshot, upload, and text tools.
- Screenshots are DOM-based, frozen into a local canvas, with pen, box, opaque redaction,
  crop, undo, and a mandatory final-image preview before image submission.
- Text is optional for images; text-only feedback is supported. Empty feedback is rejected.
- Issues appear in the sidebar, with paginated/filterable metadata, details, screenshot,
  revision-checked close/reopen, and confirmed permanent deletion.
- See [Analysis and remaining implementation work](#analysis-and-remaining-implementation-work)
  for what happens after collection.

## Privacy and limits

The WebUI is limited to one administrator and uses the existing Passkey sessions. There is
no public or Telegram-user submission endpoint. The WebUI API requires an administrator
session. Writes also require an exact Origin match and CSRF validation. The optional HTTPS
[Issues MCP](issues-mcp.md) uses OAuth access tokens after explicit administrator approval.

Image responses use `no-store`, a raster MIME type, and the existing defensive CSP. Lists and
detail JSON never embed image bytes. Audit events record the operation and issue ID, not
descriptions or screenshots.

Automatic capture is disabled on Conversation logs and Secrets & variables. The capture
filters omit form controls, contenteditable regions, private-marked nodes, the feedback UI,
hidden sections, media, iframes, and external image elements. The filters do not detect all
personally identifiable information. Visible names, text, chat information, and other private
content can remain. Always inspect and redact the preview.

DOM capture is not a browser-native screen capture. It can omit content or differ from what
the browser displays, especially fonts, remote media, complex CSS, and embedded content.
Capture and viewport metadata use the same snapshot. A resize or page change during
preparation discards the capture to prevent incorrect source metadata. Capture expires after
15 seconds. If it expires, use upload or text instead.

Source metadata contains only the section and viewport. The browser does not submit the raw
DOM, URL, query, fragment, local storage, session token, or input values. It submits only the
flattened final crop, not the original screenshot or editable layers. The browser decodes
uploaded images into canvas and re-encodes them without retaining file metadata.

- **Browser upload:** PNG, JPEG, or WebP, at most 8 MiB, 16 megapixels, and 8192 pixels per
  side. The browser scales the image to at most 2000 pixels per side.
- **Final image:** At most 2 MiB. The server independently verifies static PNG, JPEG, or WebP
  container bytes, dimensions (4096 pixels per side and 4 megapixels), and payload bounds. It
  enforces caller limits before PNG inflation. The existing imagegen raster validator is not
  a complete JPEG/WebP entropy decoder.
- **Request and rate limits:** The server enforces a 3 MiB limit while streaming JSON requests.
  Collection has a per-administrator budget of 10 per minute, in addition to general
  limits.

The SQLite adapter caps 1000 live issues and 64 MiB live attachments. Close does not free
quota; deletion does. There is no automatic retention job. Deletion does not purge backups
or snapshots. The administrator must configure backup retention independently.

## API

- `GET /api/issues?state=open|closed&before=<id>`: 25 rows, optional next cursor.
- `POST /api/issues`: UUID `requestId`, optional `description`/Base64 `screenshot`, and
  `source: { section, viewport: { width, height } }`. At least image or description is required.
  Returns 201 for creation, 200 for an identical retry, 409 for a mismatched retry.
- `GET /api/issues/:id`: detail without attachment bytes.
- `GET /api/issues/:id/screenshot`: authenticated static raster bytes.
- `PUT /api/issues/:id`: `{ revision, state: "open" | "closed" }`.
- `DELETE /api/issues/:id`: `{ revision }`; hard deletion of feedback and attachment.

A pending submission has a 30-second deadline and can be stopped. If its outcome is
unknown, the browser locks the original payload and reuses the same UUID on retry. The
payload stays locked even if a later retry returns a 4xx rejection such as 429. A known
first-attempt rejection leaves the draft editable. UUID retry keys are case-normalized,
including case-variant lookups of legacy records. Deduplication applies only while the issue
exists, not after permanent deletion.

Drafts stay in browser memory and clear on logout or session expiry. Navigation between
pages keeps an open draft. Reloading or closing the tab shows a warning but does not save
it. Issue list and detail reads are manual, not polling. If an update or deletion fails over
the network, refresh to confirm server state. A failed response does not count as a
successful operation.

## Storage / rollout / rollback

No new environment variables, credentials, or GitHub permissions are needed. Build bot,
admin and the new package together; Docker stages include the workspace manifest and
compiled core. The additive `feedback_issues` table is initialized in the existing admin
SQLite migration transaction; the table does not change policy schema or revisions. Existing
settings application and Telegram sessions are unaffected. Back up the protected admin DB
before rollout and verify the host reverse proxy accepts the bounded screenshot payload.
Do not enable request-body logging. Private screenshot data is part of the admin backup.

Rollback bot/admin together to the previous build. Older code ignores the additive table;
collected feedback remains on disk without old-build routes. Do not restore a stale settings
snapshot just to remove the UI. With phase-two analysis enabled, cancel admitted jobs before
rollback and follow its separate session-file cleanup instructions.

## Verification

Unit coverage: strict feedback contracts, persistence, actor-scoped idempotency, optimistic
revisions, metadata projections, cursor pagination, count quota, deletion, audit rollback,
and scaled pointer/crop geometry. HTTP coverage: authentication, CSRF/Origin, screenshot
validation/privacy, streamed body bounds, filter validation and lifecycle operations.

`npm run test:browser --workspace @narumitw/sumire-admin -- tests/issues.spec.ts` uses only
intercepted synthetic API traffic. It covers desktop/mobile text collection, issue management,
actual DOM capture → drawing/redaction → crop → final PNG submission, sensitive-page capture
restriction, uncertain-submit retry and expired-session draft clearing. It is not evidence of
live deployment, Safari/iOS compatibility, or reverse-proxy payload configuration.

### Phase-one local validation results

- Root `format:check`, `lint`, `typecheck`, and `build` passed.
- All 3,297 unit/integration tests passed with
  `npm test -- -- --maxWorkers=4 --testTimeout=60000 --retry=1`.
- The 7 new intercepted-API browser tests passed, including redaction pixel verification.
- The unadjusted root test run hit several 5-second timeouts under SQLite-heavy concurrency;
  an intermediate bounded-worker run also encountered one GitHub-auth HTTP `ECONNRESET`.
  The affected HTTP tests passed on an isolated rerun. No production timeout was changed.
- Docker is unavailable in the local environment, so the container target was not built.
  The CI container job must verify the updated production stages. No live deployment,
  real screenshots, real issue submissions, model calls, or GitHub workflow actions were
  exercised by the test fixtures.

## Analysis and remaining implementation work

[Phase 2](issue-analysis.md) adds real, independent Pi Durable sessions without simulated
agent or session status. It requires explicit consent for model analysis and provides
clarification or proposal reports, bounded inert wireframes, and version-bound choices. It
does not read repository source or implement a selected proposal. Follow the phase-two
rollout and retention guidance for native session data and active work. The phase-one
validation results above are historical. Implementation jobs and GitHub PR execution remain
unimplemented.

The remaining phase must explicitly approve an immutable proposal version for
`narumiruna/sumire`, then use a secret-free isolated development worker and restricted
publisher. A git worktree is not a security sandbox. Reconcile ambiguous GitHub results
before retrying mutations. Never inherit Telegram tool permissions, push to main, auto-merge
or deploy. A stored phase-two choice alone must never authorize any of these actions.
