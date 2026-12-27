# Native Pi Durable upgrade

## Ownership and contracts

See the [Gondolin sandbox](gondolin-sandbox.md#boundary-and-lifecycle) and the [CodeMode tool interface](../apps/bot/README.md#codemode).

If an unfinished MCP selection becomes invalid, inspect its effects before starting new work. Conversation isolation does not isolate filesystem, credentials, or process resources.

### Session-routing contracts

See the [bot integration's routing and recovery contracts](../apps/bot/src/agent/durable/README.md#session-routing). For upgrade verification, distinguish fresh article conversations, stable group main, and forks of the mapped source checkpoint. If a reply has no valid checkpoint, use only its bounded Telegram reply context, not the current main leaf.

Compare delivery with the native submission's `settled.answer`. Do not infer ownership from an idle conversation, transcript order, or a cached answer alone. An unsettled request must not block delivery of settled peers. Per-chat limits do not guarantee global concurrency or performance. See the [operator handoff](#session-routing-operator-handoff) for the acceptance checks.

## Pi version compatibility

- Pi 1.10 through 1.12 use `pi.tool` version 5 and `pi.live` version 4. The upgrade from Pi 1.7 also migrates SQLite storage to schema version 3 on open. Do not attach Pi 1.7 to migrated state; use a matching pre-upgrade backup.
- Pi 1.7 uses transactional `Conversation.admit(tx, draft)` for atomic recovery admission and reads codemode namespaces from extensions. It uses `pi.tool` version 4 and `pi.generation` version 3; older runtimes cannot resume these task records.
- Pi 1.5 upgrades `pi.live` documents to version 2 and renames compaction `reason` to `trigger`. It also updates the built-in generation and tool task versions. The previous runtime cannot read the upgraded documents. Take a consistent backup before starting the new runtime.
- Sumire observes consecutive conversation views and queues listener notifications off the commit line. This preserves short tool transitions without using the removed event stream API.
- Conversation views contain a bounded history window. Sumire reads the active transcript through `Conversation.context()` so view trimming does not remove session history and a reset does not retain old model context.
- A model request interrupted by a process crash consumes an attempt from the configured retry budget. With no attempts left, the Harness ends the run without an answer. A graceful close preserves pending work for restart instead.

## Stored-state upgrade

### Session document version 2

See [session document migration](../apps/bot/src/agent/durable/README.md#session-document-migration). Migration cannot infer an earlier historical main or repair acknowledged deliveries.

### Native codemode stores

Keep legacy `sumire.codemode-store` history read-only. Pi 1.3.0 has no public API to rename historical document commits. Keep the cleanup-only `sumire.codemode-call` version 1 definition installed while old persisted tasks can exist.

Failed or cancelled scripts do not commit store writes. Completed tool side effects are not rolled back. An interrupted unsafe tool is not automatically repeated, even when its calling script can resume.

## Local verification

Run from the repository root with Node.js 26.15.1 or newer. Use disposable storage; do not point tests at runtime volumes.

1. Install serially with `npm ci`. Do not install dependencies while tests run.
2. Run the focused contracts and recovery tests:

   ```bash
   npm test --workspace @narumitw/sumire -- tests/durable-tools.test.ts tests/durable-migration.test.ts tests/native-codemode-runtime.test.ts tests/codemode.test.ts tests/codemode-session.test.ts tests/admin-turns.test.ts tests/mcp-session.test.ts tests/durable-delivery.test.ts tests/durable-runtime.test.ts
   ```

3. Run the affected session-routing suites, including native conversation/migration, exact-answer ownership, registry/bot routing, reply index, recovery, policy, lifecycle, passive-context, media, and offline telemetry tests.
4. Run `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` from the root.

Session-routing verification on 2026-11-14 used Node.js 26.11.1 and npm 11.20.0:

- A clean `npm ci` and all five root gates passed. No required gate was waived.
- The test gate passed 3,864 tests across 222 files, including 2,101 bot tests. The existing headless Admin session-field/link check also passed.
- Native conversation, migration, real bot/registry routing, cached-answer, restored-admission, observer-cleanup, private related-media, and telemetry cases use offline fixtures.
- The non-failing template-literal information and Admin `localStorage` warning remain unchanged.

Deployment, live A/B/C routing, actual Logfire receipt, and controlled production-image restart remain separately authorized and unverified.

The migration tests create representative pre-upgrade SQLite fixtures, close them before backup, upgrade disposable copies, restore the backup, and verify the old state. Process tests send SIGKILL and SIGTERM at a nested-tool boundary after a completed call has been journaled. They check effect counts, script continuation, the persisted deadline, and pending Telegram delivery. These tests do not send real Telegram messages or publish to external services.

## Operator procedure

Production deployment requires a separately authorized maintenance window. The session-routing migration preserves pending work, but the [admin schema v6 upgrade](webui.md#upgrade-to-admin-schema-v6) changes the authorization epoch and invalidates old work. When crossing that boundary, drain all work and deliveries before shutdown. Test pending-work recovery only on disposable fixtures with an unchanged authorization epoch.

1. Confirm that the required gates passed and that deployment is authorized. Before starting, privately record the exact old and new image digests and backup location. Stop new Telegram input. Drain admitted work and pending replies. Record and reconcile any unresolved deliveries before upgrading. Ordinary shutdown preserves pending work; it does not drain it.
2. Stop the sole owner. Back up complete consistent state: shared administration state, every chat database, reply indexes, and referenced delivery artifacts. Include SQLite WAL recovery files when present. Do not copy only the main SQLite file while its owner is writing. Keep backups private and outside Git.
3. Rehearse migration and rollback on disposable copies with external transports disabled and offline fixtures. Verify repeat opens preserve chat identity, legacy-active-to-main adoption, history, forks, valid mappings, and outbox ownership. Verify rollback with the matching old image and pre-upgrade backup. Never attach two owners to the same database or test rollback on production volumes.
4. On copied state, verify historical checkpoints, pending work in every conversation, inspector links, permissions, cancellation, and recovery. Retain existing admitted legacy runs, including counts above four; verify new admissions wait. Verify settled peer deliveries are not blocked by an unsettled article, with no repeated confirmed effects.
5. If rehearsal passes and deployment is separately approved, use the repository-root Docker Compose flow to start one owner on production state. Keep the state volumes. Verify image digest, service health, migration, and authorization before allowing new input. Follow the separately authorized live checks below; deployment alone is not release acceptance.

Do not delete conversations to make an upgrade pass. Do not treat tool discovery, old instructions, or stored tool names as authorization.

## Rollback and limits

- Before the upgraded process admits new work, stop it, restore the consistent pre-upgrade backup, and start the matching old image.
- Do not run the old image directly on the migrated state. Pi 1.5–1.5.2 cannot resume the newer built-in tasks. A runtime from before Pi 1.5 cannot read upgraded `pi.live` documents, and its legacy store does not include later native writes. For the session-routing upgrade, an old Sumire reader also rejects `sumire.session` version 2; use the matching pre-upgrade backup.
- After external effects or deliveries, do not blindly restore an older snapshot. Reconcile effects and outbox acknowledgements first. Use a forward fix when restoring would repeat work or restore revoked access.
- Neither native replay nor the Telegram outbox guarantees exactly-once external delivery. An external effect may finish before its receipt is committed. Inspect that effect before an explicit retry.
- Source-level fixture tests are not production-image or operator acceptance. Record image rehearsal, deployment approval, controlled restart, and release acceptance separately in the existing operations handoff. Keep production IDs, content, private URLs, and secrets out of repository records.
- Do not use `/reset`, conversation deletion, or `docker compose down -v` to repair routing. Acknowledged wrong historical messages are not automatically repaired. An administrator must prove the source-request/native-answer relationship and obtain separate authorization before editing, resending, or changing mappings.

## Session-routing operator handoff

Deployment and live verification are **unverified**. Each operation below needs its own authorization; none is performed by source-level checks.

1. **Deployment operator:** complete gates, image/backup records, and disposable migration/rollback rehearsal before deployment. Expected result: one owner, preserved chat identity/main/history/mappings/pending work, and a healthy service. Production image, volumes, and provider behavior still require verification. Do not claim an on-line fix from a successful build.
2. **Bot and Logfire operator:** after authorized deployment, use existing credentials and an approved test group. Submit article A from a public non-sensitive source, addressed non-reply question B, and reply C to a known user/bot checkpoint. Obtain separate approval for message sends, model quota, and possible Morsel publication.
   - Verify A has a fresh conversation, B uses stable main, and C has a new fork of its source checkpoint. Repeat with branch/article output only when approved. Verify each source/status, native answer, publication mode, and outgoing target belongs to its own request. Confirm group main does not change.
   - Separately authorize a controlled restart with admitted work. Record metadata before stopping the sole owner. Verify pending work across all conversations resumes, and settled B/C can deliver while A remains unsettled. Verify saved status/reply targets, acknowledgements, and no repeated confirmed media/tool effects. If the required completion order cannot be observed, record that part as unverified; do not inject production faults or repeat unsafe effects to force it.
   - Confirm actual metadata receipt in Logfire, not only local enqueue. Use the comparisons below. Keep outcome records free of real identifiers, source content, prompts, share links, and secrets.
3. **Conversation administrator:** use restricted original-event access and separate repair authorization to assess acknowledged wrong historical replies. Prepare repair data only when source and native answer ownership can be proved. Actual public edits, resends, notifications, and mapping changes remain unverified and separately authorized. Do not batch replay old requests or reset a group as a substitute for reconciliation.

### Metadata-only ownership comparison

Use a narrow approved test window and placeholder values such as `<chat>`, `<session>`, `<request-A>`, `<conversation-A>`, `<submission-A>`, `<answer-A>`, and `<source-A>`. These are symbolic values, not literal production identifiers. Inspect only the named typed fields in Logfire; do not export payloads or raw log bodies.

1. Find `event.name=pi.submission.settled` for `<chat>`, `<session>`, and `<request-A>`. For an answered article, require `pi.submission_type=input` and `pi.settled_status=done`. Record `pi.submission_id=<submission-A>`, `pi.conversation_id=<conversation-A>`, and numeric `pi.entry_id=<answer-A>`.
2. Match the foreground `pi.submit` and `telegram.deliver` records by `pi.request_id=<request-A>` and `telegram.chat_id=<chat>`. Require `telegram.message_id=<source-A>`. The transport checkpoint `pi.entry_id` must equal the encoded string `<conversation-A>:<answer-A>`, not simply the numeric answer ID. Compare delivery `pi.session_id=<session>` and `pi.conversation_id=<conversation-A>` with native settlement. For article A, require `delivery.mode=publish`; ordinary B/C use `default`. Require the explicit delivery outcome, not only a completed span.
3. Match `telegram.recover_response` and media `telegram.deliver` records by chat/session/request/source. Require the same `pi.conversation_id=<conversation-A>` and encoded `pi.entry_id=<conversation-A>:<answer-A>` as native settlement. Require `recovery.outcome=delivered` or the media delivery's explicit outcome. Compare `delivery.message_id` and component receipts with restricted reply-index metadata: the session/checkpoint must agree. Recovery records need not share a trace ID with the original request. Do not infer answer ownership from trace correlation alone.
4. Match `telegram.acknowledge` for the same chat/session/request and require `delivery.outcome=acknowledged`. A delivered span without this outcome does not prove durable acknowledgement. For media, also compare confirmed component receipts; do not upload again merely to produce telemetry.
5. Repeat for `<request-B>` and `<request-C>`. Require distinct request IDs and article/main/reply conversation IDs. Compare C's native fork-parent/checkpoint metadata with its mapped source entry, not the latest leaf. Confirm the group's public inspector `activeConversation` still equals stable main. After restart, require the same chat session identity and preserved checkpoint relationships.

A missing record or checkpoint is a verification gap, not proof of correct ownership. These comparisons do not establish exactly-once delivery or a global/provider performance guarantee.
