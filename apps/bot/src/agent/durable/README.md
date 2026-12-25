# Bot Durable Integration

Start with `../pi-session-factory.ts` for runtime construction and `session.ts` for the chat session adapter.

| Module | Responsibility |
| --- | --- |
| `session.ts` | Chat owner, explicit conversation handles, model settings, submission admission, subscriptions, forks, cancellation, and shutdown. |
| `outbox.ts` | Pending response persistence, answer capture, recovery, and delivery acknowledgement. |
| `entries.ts` | Checkpoint encoding and validation, and assistant text extraction. |
| `events.ts` | Durable event translation and retry/compaction logging. |
| `state.ts` | Persisted bot document definitions and delivery data types. |
| `tools.ts` | Native tool construction and tool result adaptation. |
| `codemode.ts` | Host authorization, tool selection, and execution deadlines around native codemode. |
| `progress.ts` | Durable progress document updates and model-facing progress context. |
| `three-scenes.ts` | Open a blank canvas or withdraw a bound canvas or legacy scene. No tool accepts scene content. |
| `live-canvas.ts` | Claim and deliver the public canvas before a new live project build. |
| `canvas-target.ts` | Resolve an attributed Telegram request to one confirmed public canvas and its original owner. |
| `canvas-workspace.ts` | Bind the selected working directory to direct and nested coding calls and serialize edits to the same canvas. |
| `live-build.ts` | Record or recover a committed live revision and its reply binding. |
| `three-projects.ts` | Read a bound project, publish verified checkpoints and a final on one canvas, or save a standalone preview. |
| `migration.ts` | Legacy codemode store migration, fork restoration, and interrupted-call compatibility. |

## Ownership and Ordering

- Harness owns model turns, retries, compaction, transcript persistence, and tool scheduling.
- One chat owner manages one Harness and SQLite storage. Main, reply, and article handles share this owner, not another model loop.
- Each request selects its conversation explicitly. Its capture, subscriptions, progress, media, delivery mode, source message, and status message stay with that request.
- Record delivery intent before submission. Keep the same request ID during recovery. For an unsent intent, check that it is still pending and admit it with `Conversation.admit(tx, draft)` in the same commit.
- Foreground and recovery use only the native input submission's `settled.answer`. Validate that its entry exists in the request's conversation. Save that entry ID before delivery; do not wait for conversation idle or select the last assistant entry to determine answer ownership.
  - Missing, empty, or unanswered results use the existing unavailable/no-response path. Partial media stays with its original request.
  - Private legacy steering/follow-up can wait for explicitly related work to collect its media. This does not change the original native answer. Independent group, reply, and article requests do not acquire these relationships.
  - Recovery checks the native terminal submission rather than trusting an old `answerEntryId` cache. A cached answer with no native submission cannot authorize model replay or a reply checkpoint.
- Clear all chat delivery intents before aborting its conversations. Check current outbox membership before recovery delivery.
- Only the transport acknowledges successful delivery. Acknowledgement removes delivery artifacts and releases idle handles, not conversation history needed by reply checkpoints.
- Shutdown closes all request observations and handles before the sole Harness owner. It preserves all admitted work, including branches and articles.

Document identities and formats are defined in `state.ts`, `codemode.ts`, and `migration.ts`, not by module paths.

## Session Routing

- Each `/f`, including private-chat commands, creates a fresh native conversation with `Harness.createConversation`. It is not a shared-conversation `newTurn`, does not fork main, and receives only its explicit source and attachments. `/f` takes priority over reply routing; a replied message selects source material only.
- Addressed group messages without a reply use the stable main conversation in arrival order. Busy group inputs are not implicit steering. After reopen, wait for a retained main run to become idle before submitting new main input; do not queue it behind a run that can fail and retain queued input.
- A group reply to a confirmed pending bot status can steer only when the original and replying deliveries have the same Telegram user ID and forum topic in this chat. `delivery.groupSender` is persisted independently of tool admissions, including for articles. Bot, anonymous, and legacy deliveries without this identity cannot authorize group steering. A role or a quote is not proof of ownership.
- All other group replies create native checkpoint forks, even when the source is the current leaf. Replies to branch or article output fork that source conversation. Two replies to one checkpoint create separate branches and leave main unchanged.
- The bounded version-1 reply index retains the chat session identity and actual entry checkpoint:
  - Admitted user messages map to their native input entry; passive messages map to their actual write entry. Passive writes persist a typed source message ID. If an index write is lost, recovery can check up to 1,000 recent main entries for that exact source; it does not guess a checkpoint.
  - Final bot output and any retained progress on generated media delivery map to that request's answer entry.
  - For group forks, pending input/status aliases wait only for the source request's necessary settlement. Input replies use its input entry; status replies use its answer entry. A known unsent intent starts saved admission and waits for its native submission; it is not a missing-history fallback. Synthetic status text is not model context, and this wait does not require chat-wide idle.
  - A reply to a visible bot status whose send acknowledgement is still pending has a fixed two-second transport-correlation bound. An unresolved ambiguous reply returns unavailable rather than using progress text as article source. Unrelated non-reply input and known final-answer replies do not wait for this transport correlation.
  - Live final-answer classification takes priority over pending metadata through Telegram and durable acknowledgement. Confirmed final IDs use a bounded runtime cache, cleared on reset, so an acknowledgement failure does not reclassify a visible foreground answer as progress. After restart, ambiguous unacknowledged statuses remain pending until recovery confirms delivery; the bot does not infer delivery from text fragments.
- Missing, evicted, disabled, wrong-session, or invalid checkpoints use a fresh reply conversation with only the bounded reply context supplied by Telegram. Failed or cancelled dependencies without a valid checkpoint use this fallback. Do not claim restored history or substitute main's current leaf.
- Group passive context goes only to main. Register its pending source before it waits for main preprocessing. A reply fork retains its checkpoint history without copying any later passive tail; articles receive no passive context.
- Article cancellation ownership starts before asynchronous status lookup. Recheck its generation after the lookup, including failed lookups. Cancelled work cannot load sources, submit model input, publish, or send early usage and configuration notices.
- Existing authorization, addressing, bot-to-bot limits, and multiple-bot mention rules still apply. A reply to a user message must still address the bot.
- Ordinary private messages use `newTurn`. Save the prepared question and its delivery in the outbox before waiting for the current capture and selected conversation to finish. Recovery respects the same `waitForTurn` flag. Replies to completed bot messages retain private branch navigation.
- Private corrections and group status replies bypass the ordinary queue. Wait for the target's admission and placement, then check its outbox record and membership in the live run. Admit the steer and its delivery in one Harness commit. This shares the active conversation's permit. A reply to an article status cannot steer the ordinary conversation. If the target has already settled, fork its answer. A missing checkpoint uses the normal group reply fallback or a missing-target notice in private; never substitute the current conversation.
- The first input in a live run owns its progress and tool activity. If a correction starts a separate run, show its updates on the correction's status in the target conversation. If it joins an existing run, keep updates on the original status.
- A steer and its input commit together. A missing native input never authorizes replay. A steer records the preceding input's submission ID in `steerAfter`. Foreground and recovery compare native answer IDs, not text. For a shared answer, deliver only a confirmation to the correcting message. A separate answer belongs to the correction.
- Set `afterFailedRun: "withdraw"` in all chats to override Pi Durable’s default of keeping queued inputs after failure. A queued correction settles as `unanswered` with reason `run_failed` instead of waiting for the next question. It has no checkpoint; acknowledge its failure notice without indexing a reply.

### Admission and Recovery

The fixed admission limit is four active conversation admissions shared by the whole chat: main, reply, and article work use the same slots. A slot remains held until its admitted conversation is idle. Source loading and source-checkpoint waits do not hold a chat-wide submission gate. Main retains its own arrival order.

On reopen, recovered live runs reserve slots before scheduling resumes. A foreground request resumes retained native work before waiting for its permit, so a full cold owner can free capacity. Metadata-only open does not resume work. Outbox intents interrupted before native submission queue for the same permits before new foreground work. Their admission waits do not occupy delivery slots. Foreground prompt starts admission-only recovery when a reopened owner has unsent intents and no recovery is active. Transport still owns delivery and acknowledgement; saved delivery intents remain pending. Admission work is shared by request ID with transport recovery. New input waits for older inputs in its own conversation, not for other conversations. This wait does not reserve a foreground slot. Already admitted legacy runs are retained even if they exceed four; new work waits for capacity. This limit does not discard existing work.

Outbox recovery scans request readiness independently. Unsettled runs do not occupy delivery slots. At most four recovery deliveries are active per chat; a slow article does not block an already settled main or branch response. Recovery-only owner eviction waits for pending work and active deliveries. These are transport bounds, not a second model scheduler or a global/provider concurrency or performance guarantee. Existing byte, time, tool, URL-safety, and policy limits are unchanged.

### Session Document Migration

`sumire.session` version 2 stores `mainConversation` in addition to `activeConversation`. Native document migration adopts the legacy active conversation as the initial main before scheduling. It retains the chat `sessionId`, history, forks, pending outbox, and valid reply index; it does not reconstruct an unknown historical main. Invalid state or a missing main/active conversation fails closed.

Group branches do not replace main. Private ordinary navigation retains the active-conversation behavior. The public inspector field `sumire.session.activeConversation` remains compatible: it identifies stable main for group routing and the selected conversation for private ordinary chat. No Admin UI or contracts schema change is required.

## Storage Decision

Retain shared administration storage and one Harness with independent SQLite storage for each loaded Telegram chat. This is a Sumire design choice, not a Pi Durable requirement. Pi Durable supports multiple conversations in one Harness and table prefixes for separate logical storages in one SQLite file.

```mermaid
flowchart TD
    Bot[Sumire process] --> Admin[Shared administration state]
    Admin --> AdminDB[(admin.sqlite)]
    Bot --> Registry[Chat session registry]
    Registry --> A[Chat A Harness and capabilities]
    Registry --> B[Chat B Harness and capabilities]
    A --> ADB[(Chat A session.sqlite)]
    B --> BDB[(Chat B session.sqlite)]
```

### Boundaries

- Shared administration state stays in `.telegramagent/admin.sqlite`. It includes chat metadata, policy, and managed runtime configuration. Pi-owned provider authentication files remain separate; chat databases do not isolate credentials.
- Each chat keeps `.telegramagent/sessions/<chat-id>/durable/session.sqlite`. It holds all of that chat's conversations, forks, tasks, documents, and pending responses. A conversation is not a separate database.
- Preserve the [document scopes and checkpoint fork policies](state.ts) when changing storage.
- Conversation and entry IDs belong to their chat's storage. Resolve checkpoints through the owning chat and session identity, not a numeric ID alone.
- The factory creates separate tool registries, permission guards, and MCP connections for each chat. New sessions, recovery, forks, and scheduled work use the current applied bot model, thinking level, and permissions, not old session selections. Check approval and pause status separately for each chat. Recovery must verify the authorization epoch and capability identity before executing stored work.
- One active Harness owns each logical storage. Creation, inspection, recovery eviction, reset, and shutdown must coordinate through the existing session registry. Close the old owner before acquiring its replacement. SQLite transaction locks are not Pi scheduler coordination.
- Ordinary shutdown preserves admitted work in every conversation. `/cancel` withdraws all target-chat work, including main, branches, articles, pending inputs, and article source loads; `/reset` also removes that chat's stored state and reply index. Neither command affects a peer chat. Published 3D scenes and private canvas working files are outside chat storage and survive both commands. Global administration invalidation still cancels cached work across chats.
- Separate databases do not themselves isolate process memory, credentials, or host failures. Coding tools use the [Gondolin boundary](../../../../../docs/gondolin-sandbox.md) by default. Native tools, other host capabilities and MCP run without VM isolation. Switching backend invalidates pending work, not completed history. Do not run multiple bot replicas against the same state directory.

### 3D scene binding

[`pi-threejs`](../../../../../packages/pi-threejs/README.md) defines the tool contracts and bundles the `create-threejs-project` skill, not an auto-loaded extension. The bot injects the request handlers and explicitly registers model-only, sequential tools. Only `threejs_read_project` is safe to replay. Skill discovery and selection do not authorize calls.

The Telegram adapter records the authenticated sender and topic on the pending delivery. A scene tool requires its own live tool slot and one placed input with that request ID; a model-supplied actor, a queued steer, or a saved link alone cannot select a scene. Store committed scene references with the exact native answer before transport delivery (including recovery). A reply inherits the exact target's scene when it uses no scene itself. A request that uses a different scene binds its own answer to that scene. A request that uses multiple scenes has no answer binding. Never select the latest scene in the chat. For withdrawal, a private continuation can select one unambiguous scene in its own conversation and topic. A correction shares no scene selection. Only a separate, attributable turn can use its sender-scoped tools.

When an unanswered delivery leaves the outbox, keep its single scene reference under the sender, topic, and Telegram status ID in the chat session. This reference is not a history checkpoint. A new authorized reply can use the scene without replaying the interrupted task or restoring revoked work. Withdrawal still requires the creator in Telegram. Only the administrator can restore visibility. Reset removes these session references.

Scene data and visibility live in the separate `three-scenes.sqlite` state file. A create receipt keyed by the admitted request recovers an already committed publication without giving it another ID. Mutations are unsafe to replay. Delivery acknowledgement does not change the public scene.

With the worker, Telegram delivery and all three live permissions available, Pi calls `threejs_open_canvas` with `{}` before writing files for a new public work. The host opens a blank canvas for the source message, reserves delivery in SQLite, sends the link, saves its positive message ID and rechecks the live request and grants. A pending send is not a receipt. Do not resend or publish after uncertain delivery. If Telegram accepted the message, the creator can still withdraw the canvas. A completed receipt is reusable after a restart. The tool returns the confirmed canvas ID, URL, canvas revision, `workspacePath`, visibility and delivery status, not the project HTML.

`threejs_read_project` requires its own grant and a single admitted request. Resolve the current canvas or an authorized reply. Verify the original chat, topic, public visibility, delivery and active release before reading. This tool inspects the live revision, not the working files. It is not required for editing and grants no workspace access. Do not accept a caller-supplied ID or URL. With read access enabled, store the optional private source snapshot with the publication intent in the project database. Keep only snapshots for the current and preceding final releases after commit. Copy the matching snapshot on rollback and discard a failed intent's snapshot. Never serve snapshots from the viewer.

`threejs_build_project` is the only 3D authoring tool, even for simple geometry. A live build with `path` uses the selected working files. Only the active release on a public canvas supplies files to the viewer. A failed build leaves the current release (including a checkpoint) or blank canvas in place. Project-only access does not grant live publication. `threejs_unpublish_scene` also works for stored JSON drawings without a project worker. Those drawings remain viewable but no Pi tool reads or changes their contents.

### Three.js project replies

Any identified human in the original approved group and topic can edit and publish on a public canvas. Check the actual sender separately from the stored creator. Private chats and standalone projects remain creator-only. Never transfer ownership or withdrawal rights.

Resolve the original Telegram canvas message or a confirmed linked reply against the delivery receipt, visibility, chat and topic. Keep the exact live binding with the answer or interrupted status, even for a blank canvas or a follow-up without a build. A URL, file path, title or conversation alone grants no edit access. Reject conflicting targets. An unrelated reply may start a new work only on a canvas delivered for that request. Reset clears session links, not the original canvas receipt.

For standalone previews and publication notices, retain creator, chat and topic bindings and the original approval rules. When the first standalone build fails, only the creator in that chat and topic can retry by replying to the exact answer or interrupted status. The retry allows a new build with `path`, not rollback. An unrelated reply, a follow-up without a failed attempt, and a save error do not create a retry link. Do not infer missing links from text or replay a build on recovery.

The original status, a confirmed replacement notice, and subsequent failed retries share one key derived from the first request ID. Acknowledgement saves replacement IDs without inventing a transcript checkpoint. The first successful save replaces the retry link with the real project ID, including for replies to earlier failures. For older sender-scoped live retries, resolve the failure link to the canvas’s project if it has since been published. Recheck the link before saving so concurrent reply forks cannot create two projects. A later success in the same request also clears the failure. Failed updates stay linked to their existing project.

### Private canvas workspace

Use `.telegramagent/threejs/<canvasId>` in the existing state volume, separate from sessions and releases. With the live and coding grants, mount only that directory at `/threejs/<canvasId>/` alongside `/workspace` on Native and QEMU. Direct and nested coding calls must belong to the authorized input. Only restricted file tools and `just_bash` get the virtual mount on Native. Native host `bash` and Telegram `/bash` do not get the mount, but host commands can access the bot’s files outside the virtual filesystem. Serialize edits for the same canvas across reply forks, not just individual tool calls.

The prompt supplies the bound root for edits. New work uses the delivered `workspacePath`. Instruct Pi to pass the exact virtual root `/threejs/<canvasId>` as the live build `path`. Resolve validated legacy relative paths only within that canvas. Only standalone previews resolve paths relative to the chat workspace. Never auto-import an older project. Follow the [creator-confirmed copy procedure](../../../../../docs/webui.md#canvas-working-files) only for an empty root.

### Live publication and recovery

A project checkpoint is a public revision, not a conversation checkpoint. Keep `projectCheckpoint` and the in-flight `projectPublication` separate from the terminal `projectPreview` receipt.

1. After validating input, permissions and target, reserve each checkpoint attempt in `checkpointTasks` with `api.commit` before calling the worker. Count each task once, even on failure or restart. Reject a third attempt before calling the worker. A failed final can be retried; reject further builds after one successful final. Do not combine rollback with checkpoints.
2. After a successful checkpoint, bind subsequent builds to its project, canvas, normalized path within the canvas and expected revision. Build and check both viewports at each stage. Before publishing the verified files, recheck the live request, sender, topic, grants, delivery receipt, visibility and revision. Never overwrite a newer revision from another reply.
3. Keep the shared retry key separate from publication keys. The final uses the request ID; checkpoints also include the stage and attempt number. The project store and Durable commit separately. Check for a lost receipt before acknowledging delivery and on restart. Recover only the matching, still-current revision. If another reply replaced it, stop the original request rather than overwriting the newer edit. Never replay an interrupted build or finish an uncommitted switch on restart.
4. If a request stops after a checkpoint, preserve the live canvas and project binding for replies. Do not send a checkpoint notification or infer completion from it. Only a successful live final supplies a completion receipt. Standalone recovery can deliver a saved preview; a retry can replace an unsent draft, not a bound, invalidated or published one.

The current revision can be a checkpoint. Retain the preceding final for explicit rollback, never an intermediate revision. Rollback publishes a release without changing the working files. Treat older releases without a stage as finals. See [project recovery](../../../../../docs/webui.md#project-recovery) before changing versions.

### Reasons and Alternatives

Independent files match the current session-scoped state, chat-specific tool instances, and per-chat reset and close operations. They also avoid sharing a database's writer lock between chats. This is not a measured speed improvement: all chats still share the process and host resources. The costs are more files, connections, and Harness instances, plus separate reads for cross-chat history queries. Startup recovery already releases idle historical owners; this decision adds no new eviction policy.

The alternatives remain out of scope:

1. **One file with separate table prefixes:** preserves logical storage separation, but shares the SQLite writer lock and file-level failure and backup boundary. It reduces database-file count without removing per-chat Harness management.
2. **One Harness with conversations for multiple chats:** supported by Pi, but requires changes to session-scoped documents, chat ownership, outbox routing, permissions, MCP resource selection, and reset behavior. Pointing current Harness instances at the same tables is not this design.

Reconsider the layout only when a measured resource or query problem warrants the change. Do not add a new backend, migration, configuration option, or distributed owner mechanism for a hypothetical load.

## Regression Evidence

The storage audit found two gaps: persistence of both chats' selected forks and outboxes after reopen, and preservation of a peer chat during targeted cancel/reset. Three cases in `durable-runtime.test.ts` close those gaps. Existing owner-handover and recovery tests remain in use; they are not duplicated.

All paths below are relative to `apps/bot/tests/`. The SQLite tests use disposable storage and offline model/transport fixtures. Registry-only tests supplement them with controlled lifecycle races.

| Contract | Test and observable evidence |
| --- | --- |
| File paths, identity, forks, and outboxes | [`durable-runtime.test.ts`](../../../tests/durable-runtime.test.ts), `keeps chat identities, selected forks, and outboxes independent after reopen`: exact file paths; distinct session identities; both selected forks, checkpoints, and outboxes survive reopen; transcripts exclude discarded and peer context; acknowledgement in one chat leaves the peer outbox unchanged; recovery makes no new model request. |
| Targeted lifecycle commands | `durable-runtime.test.ts`, `keeps the peer chat active and its outbox intact through targeted %s`: cancel/reset leaves the peer's running request, selected fork, identity, outbox, and reply index intact across reopen; reset deletes only the target files and creates a new identity; cancel retains the target identity and history but clears its outbox. |
| Private storage | `durable-runtime.test.ts`, `reopens the same chat identity and transcript, accepts images, and keeps storage private`: directory mode `0700`, database mode `0600`, retained identity and transcript. |
| Owner handover | [`durable-inspection-lifecycle.test.ts`](../../../tests/durable-inspection-lifecycle.test.ts), `cancels and drains a recovery-only owner's read before close and blocks a second owner until close ends`: no second factory call until the old read drains and storage close finishes; replacement retains identity; eviction does not abort work. |
| Idle historical owners | `durable-runtime.test.ts`, `closes idle historical databases and lazily restores their transcript on new input`: both historical owners close; later input reopens only its chat and restores only its history. |
| Failed delivery and adoption | [`session-registry.test.ts`](../../../tests/session-registry.test.ts), `evicts only after successful recovery delivery (success=%s)` and `does not evict a recovery session adopted by a live caller`: failed delivery retains its owner and intent; a live caller prevents recovery-only eviction. |
| Failed turns and withdrawal | `durable-runtime.test.ts`, `keeps a failed turn pending and recovers its %s delivery without retrying the model` and `withdraws failed-turn delivery through explicit %s`: terminal requests are reused; cancel/reset removes the pending fallback. |
| Crash retry budget | `durable-runtime.test.ts`, `settles killed input within a %i-attempt budget`: SIGKILL consumes the attempt budget without duplicating the admitted input. |
| Unsafe effects and deadlines | [`native-codemode-runtime.test.ts`](../../../tests/native-codemode-runtime.test.ts), `resumes the journal after %s without repeating completed or interrupted unsafe effects` and its deadline case: SIGTERM/SIGKILL retain effect counts; expired deadlines prevent continuation effects. |
| Startup authorization | [`durable-startup-policy.test.ts`](../../../tests/durable-startup-policy.test.ts), `blocks still-permitted capabilities and model HTTP requests until all old scopes are cancelled` and `keeps admission independent for each chat and guards direct native capability execution`: changed-trust recovery admits no old effects; a blocked chat does not block its ready peer. |

### Focused Session-routing Verification

Verified offline focused runs cover:

- `durable-conversation-routing.test.ts`: fresh native conversations, independent execution/abort, checkpoint fork snapshots, and native document migration.
- `session-routing-migration.test.ts`: legacy selection adoption, retained identity/history/pending work, repeated opens, matching pre-upgrade backup restore, and unchanged inspector projection.
- `bot-session-routing.test.ts` with existing bot tests: independent article/main/reply transport routing and request-owned status/delivery behavior.

On 2026-11-14, Node.js 26.11.1 and npm 11.20.0 passed clean `npm ci` and all five root gates: `format:check`, `lint`, `typecheck`, `test`, and `build`. The root test run passed 3,864 tests across 222 files, including 2,101 bot tests. The existing headless Admin session-field/link test also passed. The routing suite includes real bot/registry/Harness cases, restored admission limits, pending-status/final-answer races, and cancelled-child observation cleanup. Checks used offline fixtures, not real providers, Telegram, or Morsel.

The first full run found three dependent failures: private related-media collection and two tests that assumed a prompt waited for the entire queue. Media collection remains request-owned; queue tests now wait explicitly for native idle. Final gates passed without exceptions. Only unchanged non-failing template-literal information and the Admin `localStorage` warning remain. These results do not establish production deployment, actual Logfire receipt, or live A/B/C/restart acceptance.

### Historical Storage Verification (2026-11-09)

These results predate the session-routing implementation. They are not its release gates.

Run from the repository root with Node.js 26.15.1 or newer:

```sh
npm test --workspace @narumitw/sumire -- tests/pi-session-factory.test.ts tests/session-registry.test.ts tests/durable-runtime.test.ts tests/durable-delivery.test.ts tests/durable-startup-policy.test.ts tests/durable-inspection-lifecycle.test.ts tests/native-codemode-runtime.test.ts
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

On Node.js 26.11.1 and npm 11.20.0, the focused run passed 115 tests across seven files. All five root checks passed; the root test run passed 3,364 tests across 209 files, including 1,904 bot tests. Checks ran in sequence without a concurrent test suite or dependency installation.

Non-failing diagnostics came from unchanged code: a Biome informational template-literal diagnostic in `packages/github-notifications/tests/review-regressions.test.ts`, and Node's experimental `localStorage` warning in the admin suite. No check was skipped or waived.

## Operations and Verification Limits

The [admin schema v6 migration](../../../../../docs/webui.md#upgrade-to-admin-schema-v6) changes the authorization epoch. Drain work and pending deliveries before upgrading; old work must not resume under new permissions. The per-chat storage layout is unchanged, but session routing upgrades `sumire.session` to version 2. Follow the [native Pi Durable upgrade and recovery procedure](../../../../../docs/pi-durable-native-upgrade.md), including its session-routing operator handoff and metadata-only comparisons. Keep one storage owner, retain the state volume, and never use `docker compose down -v`.

Current routing root gates passed as recorded above; historical results are separate. Deployment, live article/main/reply checks, and a controlled restart require separate authorization and remain unverified. Offline fixtures do not establish live provider acceptance, Telegram/Morsel delivery, production-image recovery, or performance.

Back up full consistent state, including WAL when present. Rollback before new work or external effects requires the matching old image and pre-upgrade backup; do not attach an old image to migrated state. After deliveries or other external effects, reconcile receipts and acknowledgements before a restore or retry. Already acknowledged wrong historical messages are not repaired automatically. Never delete history or reset a chat to repair this routing error.
