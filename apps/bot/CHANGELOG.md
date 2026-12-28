# @narumitw/sumire

## 0.30.0

### Minor Changes

- [#457](https://github.com/narumiruna/sumire/pull/457) [`ae8fc15`](https://github.com/narumiruna/sumire/commit/ae8fc1509d7a1d275e7f33a24c5b9cb457af3ef1) Thanks [@narumiruna](https://github.com/narumiruna)! - Bundle Lean 4, elan, and Lake for offline use in Docker and the QEMU coding VM.

## 0.29.1

### Patch Changes

- [#454](https://github.com/narumiruna/sumire/pull/454) [`5649eeb`](https://github.com/narumiruna/sumire/commit/5649eebe0997ce40d0631f2e8ffeb9451f0433f2) Thanks [@narumiruna](https://github.com/narumiruna)! - Update Pi to 1.12, align OpenTelemetry with Logfire, and patch the HTML parsing and HTTP dependencies.

## 0.29.0

### Minor Changes

- [#441](https://github.com/narumiruna/sumire/pull/441) [`6023bb0`](https://github.com/narumiruna/sumire/commit/6023bb0231cc9b0de9865b10ee3b54f918ce1ed4) Thanks [@narumiruna](https://github.com/narumiruna)! - Add 開啟 and 下載 buttons to Telegram links for Three.js canvases and published projects. The downloaded HTML loads assets from the current public version and requires a network connection.

### Patch Changes

- [#439](https://github.com/narumiruna/sumire/pull/439) [`385dd93`](https://github.com/narumiruna/sumire/commit/385dd939421b87dfe98924582e957bafa2dd3573) Thanks [@narumiruna](https://github.com/narumiruna)! - Remove per-creator and installation-wide count limits for Three.js projects and live canvases. Standalone draft and file size limits still apply.

- [#442](https://github.com/narumiruna/sumire/pull/442) [`032a3d2`](https://github.com/narumiruna/sumire/commit/032a3d2901e4cfb3531d45d4c18f85f2b1516f22) Thanks [@narumiruna](https://github.com/narumiruna)! - Make WebUI navigation and mobile chat actions easier to find. Preview permission changes and repeated schedules, clarify setup and recovery steps, and use local dates in the audit log. Match issue actions to the interface language and expose scene publication and camera controls.

## 0.28.0

### Minor Changes

- [#438](https://github.com/narumiruna/sumire/pull/438) [`7f7231d`](https://github.com/narumiruna/sumire/commit/7f7231d138103350b5da4ea526d5019dc2085ec8) Thanks [@narumiruna](https://github.com/narumiruna)! - Filter Tool permissions by one or more sources and review which tools gain or lose permission when an MCP server gate changes. The directory keeps pending edits while you search or switch views.

### Patch Changes

- [#436](https://github.com/narumiruna/sumire/pull/436) [`cb64c77`](https://github.com/narumiruna/sumire/commit/cb64c77acdf3e00289c4adc93a34f0221b80ed23) Thanks [@narumiruna](https://github.com/narumiruna)! - Clarify that users can reply directly to linked Three.js follow-ups, including requests for the creator to confirm a one-time import, without finding the original canvas message.

## 0.27.0

### Minor Changes

- [#426](https://github.com/narumiruna/sumire/pull/426) [`b15b09a`](https://github.com/narumiruna/sumire/commit/b15b09acaffd5ec940186451fdcb6f737b3caef0) Thanks [@yokonosumire](https://github.com/yokonosumire)! - Let group members correct their own running task by replying to its progress message in the same topic. Other members' replies still open separate branches.

- [#428](https://github.com/narumiruna/sumire/pull/428) [`0b72b68`](https://github.com/narumiruna/sumire/commit/0b72b68d337e5d7b659146c5b8cde0c53044ab59) Thanks [@narumiruna](https://github.com/narumiruna)! - Add `just_bash` for offline commands on the native backend. It can read and write the chat workspace but cannot run host programs or use GitHub or Otter credentials.

- [#424](https://github.com/narumiruna/sumire/pull/424) [`b67e675`](https://github.com/narumiruna/sumire/commit/b67e675939c442b0e9f3283643378dfdadf42dbf) Thanks [@narumiruna](https://github.com/narumiruna)! - Return canvas metadata after confirmed delivery. Add an optional `threejs_read_project` permission so creators can inspect the active live build and its saved source before editing.

- [#430](https://github.com/narumiruna/sumire/pull/430) [`73e5e11`](https://github.com/narumiruna/sumire/commit/73e5e116bdaf0dc62c9563380d2aaded8f35b0f4) Thanks [@narumiruna](https://github.com/narumiruna)! - Restrict native `read`, `write`, `edit`, and `just_bash` to the current chat’s `/workspace` and read-only enabled skills under `/skills`, including CodeMode calls. Existing files stay in `.telegramagent/sessions/<chat-id>/native-workspace`. Use relative paths or `/workspace/...` instead of old absolute host paths. `just_bash` can read and write the workspace without file tool grants. Native does not provide VM isolation.
  
  Drain work and replies and back up state and workspaces before upgrading. Roll back only with a matching backup. Older native file tools can access host files as the bot user.

- [#434](https://github.com/narumiruna/sumire/pull/434) [`06a5ed6`](https://github.com/narumiruna/sumire/commit/06a5ed6e190311ac93c05b34d4032658f776cd48) Thanks [@narumiruna](https://github.com/narumiruna)! - Restore Pi’s host `bash` on the native backend as a separate, opt-in tool. Existing `native_bash` grants become `just_bash`, not host `bash`. Rename the native file permissions to `read`, `write`, and `edit`. QEMU and native keep separate grants. If the tool list is full, the bot starts and retries the remaining grants on a later startup.
  
  Telegram `/bash` now uses host `bash`. Disable the slash command before granting `bash` if only Pi should run host commands.

- [#435](https://github.com/narumiruna/sumire/pull/435) [`9051682`](https://github.com/narumiruna/sumire/commit/9051682ae79eb00f618c9090acfbb7b3f0dc852e) Thanks [@narumiruna](https://github.com/narumiruna)! - Keep each live Three.js canvas in its own persistent working directory. Members of the original group and topic can reply to resume edits and publish to the same canvas. Only the creator can withdraw it in Telegram.

- [#431](https://github.com/narumiruna/sumire/pull/431) [`3eeca18`](https://github.com/narumiruna/sumire/commit/3eeca1860ee6ac4e4472b4477326ee824d5c9c45) Thanks [@narumiruna](https://github.com/narumiruna)! - Manage Telegram slash commands for all chats in the WebUI. Pause commands without losing your selections, or disable direct `/bash` without revoking Pi's shell permission. The bot enforces saved restrictions even when Telegram shows a cached menu.

- [#429](https://github.com/narumiruna/sumire/pull/429) [`d1946de`](https://github.com/narumiruna/sumire/commit/d1946de11ce20c10a99b31e81bc1249c276190e4) Thanks [@narumiruna](https://github.com/narumiruna)! - Add `/bash <command>` to run host Bash directly in Telegram without Pi. On native, this requires `bash` and an enabled, unpaused `/bash` command. Anyone in an active chat can then run commands as the bot user. Results stay in the originating chat.

### Patch Changes

- [#422](https://github.com/narumiruna/sumire/pull/422) [`34f8e45`](https://github.com/narumiruna/sumire/commit/34f8e45e199dbe7592ad1cb774b2c1c6d85c7b66) Thanks [@narumiruna](https://github.com/narumiruna)! - With Live Canvas enabled, publish requested 3D works and their bundled assets by default without a separate confirmation, even in private chats. Respect requests not to publish. Explain in the Telegram link message that the canvas starts empty and updates automatically. Report completion only after the final version is published, not after a local browser test.

- [#425](https://github.com/narumiruna/sumire/pull/425) [`0e80a06`](https://github.com/narumiruna/sumire/commit/0e80a06414ce342afe02c2d7819a7b85e0e2aaf6) Thanks [@narumiruna](https://github.com/narumiruna)! - Simplify the Three.js creation skill and clarify how to handle workspace changes after a rollback.

- [#427](https://github.com/narumiruna/sumire/pull/427) [`c835bfb`](https://github.com/narumiruna/sumire/commit/c835bfbd08c17ff6d3fa037af0a33445b7ad8607) Thanks [@narumiruna](https://github.com/narumiruna)! - Withdraw queued corrections when a group task fails so they do not stay pending or affect another member's next question.

## 0.26.0

### Minor Changes

- [#416](https://github.com/narumiruna/sumire/pull/416) [`b36e87f`](https://github.com/narumiruna/sumire/commit/b36e87fec2ee48e3d32c2c4925cb8508905d6b34) Thanks [@narumiruna](https://github.com/narumiruna)! - Run confirmed Three.js projects directly on live canvases, including textures, GLB/glTF scenes, custom shaders and animation. Support partial drawing edits and paged reads. Increase project capacity to 128 MiB each for source and output by default, adjustable with `THREE_PROJECT_MAX_MIB`. Rebuild and recreate the bot, worker and display services together.

- [#394](https://github.com/narumiruna/sumire/pull/394) [`30f59e9`](https://github.com/narumiruna/sumire/commit/30f59e9e922b358bf7f289cfc5a3134759eace87) Thanks [@narumiruna](https://github.com/narumiruna)! - Enable Three.js projects in approved Telegram groups and supergroups. Group members can see previews, but only the creator can update, publish, or withdraw a project in its original chat and topic. Replies to linked follow-ups retain the same project URL. Review existing Three.js project build grants before upgrading because they now include approved groups.

- [#399](https://github.com/narumiruna/sumire/pull/399) [`19379c0`](https://github.com/narumiruna/sumire/commit/19379c0206066b94554fdd5c5125f112c24abb9b) Thanks [@narumiruna](https://github.com/narumiruna)! - Open a public Live Canvas before drawing in Telegram chats with all four scene tools enabled. Anyone with the link can watch updates without signing in. Creators can withdraw the canvas separately from the full interactive project, which still requires explicit publication approval. Improve offline preview capture and add diagnostics for delivery, rendering, cleanup and publication.

- [#414](https://github.com/narumiruna/sumire/pull/414) [`51818fe`](https://github.com/narumiruna/sumire/commit/51818fe86cbb6bafe5baa6f90216c339f7081d0e) Thanks [@narumiruna](https://github.com/narumiruna)! - Build and preview interactive Three.js projects without QEMU. Native deployments use a separate offline Docker worker. With `SUMIRE_ORIGIN` configured, GitHub Actions starts the display service on both backends and the worker on native. Review existing Three.js project build permissions and wildcard routing before upgrading: previously published projects can become reachable again. New releases still require creator confirmation.

- [#413](https://github.com/narumiruna/sumire/pull/413) [`ca1275e`](https://github.com/narumiruna/sumire/commit/ca1275e12e66f2bbf096d12e3ad671fe61dc5acb) Thanks [@narumiruna](https://github.com/narumiruna)! - Default GitHub Actions deployments to `native` for trusted chats. Set the repository variable `BOT_VM_BACKEND=qemu` to retain VM isolation for coding tools. Local runs and Compose still default to QEMU. Native images omit Gondolin, QEMU, and guest images. To use read, write, edit, or bash directly or through CodeMode, grant the corresponding `native_*` permissions in the WebUI. Native tools can access bot data and credentials.

- [#420](https://github.com/narumiruna/sumire/pull/420) [`14037ad`](https://github.com/narumiruna/sumire/commit/14037adad03f5dfc25404f70e85f1b961ded48a1) Thanks [@narumiruna](https://github.com/narumiruna)! - Show progress on the original Live Canvas with up to two checkpoint attempts before the final build. Each verified checkpoint makes the project and all bundled assets public immediately, without an extra Telegram notification. Rollback restores the preceding final, not a checkpoint.
  
  The bundled `create-threejs-project` skill provides on-demand guidance without changing tool permissions.

- [#418](https://github.com/narumiruna/sumire/pull/418) [`1416fea`](https://github.com/narumiruna/sumire/commit/1416feab1c9a6fbe3ab238302344f5b22e8f0dd6) Thanks [@narumiruna](https://github.com/narumiruna)! - Use Three.js projects for all new 3D works. Publish verified live builds and bundled assets automatically on the original canvas without a second hostname, Telegram screenshots or a confirmation button. Existing JSON drawings remain viewable but are no longer editable.
  
  Review the Three.js scenes group before rollout. The new `threejs_open_canvas` permission replaces the JSON tools only for installations that had all four scene grants and permission to build projects. Rebuild the bot, worker and any standalone display service together.

- [#393](https://github.com/narumiruna/sumire/pull/393) [`41094b0`](https://github.com/narumiruna/sumire/commit/41094b0d2df9021d8397fe60ff9f7f44cd9bb3ae) Thanks [@narumiruna](https://github.com/narumiruna)! - Use `SUMIRE_ORIGIN` for the WebUI, JSON scene links, and interactive Three.js project subdomains. Before deploying, rename `ADMIN_ORIGIN` to `SUMIRE_ORIGIN`. The separate `THREE_PROJECTS_BASE_DOMAIN` setting is no longer used. Configure wildcard DNS and TLS under the Sumire hostname before publishing projects.

- [#412](https://github.com/narumiruna/sumire/pull/412) [`4b99d0c`](https://github.com/narumiruna/sumire/commit/4b99d0cde3e3f3c325f46ba72a27968dc56b893e) Thanks [@narumiruna](https://github.com/narumiruna)! - Edit or combine up to five Telegram images through Codex. Approve `edit_image` in **Tool permissions** to allow selected images to be uploaded to ChatGPT. Existing `generate_image` grants remain text-only. Older indexed images also require `read_chat_attachment` and must come from the same chat and topic.

- [#409](https://github.com/narumiruna/sumire/pull/409) [`14eb054`](https://github.com/narumiruna/sumire/commit/14eb0547aa12711a47478ee6dbf309ee6c9b21e2) Thanks [@narumiruna](https://github.com/narumiruna)! - Switch Telegram between default long polling and an authenticated HTTPS webhook in the WebUI without restarting Sumire. Save the mode per bot, queue webhook updates before acknowledging them, and suppress duplicate deliveries across mode changes.

### Patch Changes

- [#417](https://github.com/narumiruna/sumire/pull/417) [`8f298ee`](https://github.com/narumiruna/sumire/commit/8f298ee092909a5e95fa9327113c65ab07a5de29) Thanks [@narumiruna](https://github.com/narumiruna)! - Start live canvases with a light gray grid and a waiting message instead of a sample model. Unedited canvases also use the blank view, and the first drawing patch starts with no objects.

- [#395](https://github.com/narumiruna/sumire/pull/395) [`059c686`](https://github.com/narumiruna/sumire/commit/059c686d1673f0fdfb2b844c94aad1192a3f31bb) Thanks [@narumiruna](https://github.com/narumiruna)! - Refresh the admin sign-in and passkey registration screens with a responsive garden illustration. Place first-time setup instructions below the sign-in button and move the language selector to the upper right.

- [#396](https://github.com/narumiruna/sumire/pull/396) [`7460352`](https://github.com/narumiruna/sumire/commit/74603524811bee3926bb44bd5c902a3e2a0ed4ca) Thanks [@narumiruna](https://github.com/narumiruna)! - Extend the sign-in page's garden theme to the admin workspace, Issues MCP consent page, and public 3D viewer controls. Keep scene content and access decisions unchanged.

- [#405](https://github.com/narumiruna/sumire/pull/405) [`463c9ee`](https://github.com/narumiruna/sumire/commit/463c9eeae9069f93ec2d042aa2463c183e81893b) Thanks [@narumiruna](https://github.com/narumiruna)! - Use the ivory flower on a deep green background for the admin favicon, navigation, sign-in, and passkey registration screens.

- [#391](https://github.com/narumiruna/sumire/pull/391) [`520cd8c`](https://github.com/narumiruna/sumire/commit/520cd8ca03b9ba7284891018af3f51c17c6c0c1e) Thanks [@narumiruna](https://github.com/narumiruna)! - Keep the original 3D scene available when its creator replies to a later answer or an interrupted progress message in the same Telegram reply chain.

- [#410](https://github.com/narumiruna/sumire/pull/410) [`673e8a6`](https://github.com/narumiruna/sumire/commit/673e8a656ba9b9ae6bd6a5df648f4d0d4d4aca41) Thanks [@narumiruna](https://github.com/narumiruna)! - Upgrade the Node.js runtime to 26.15.1 to fix CVE-2026-143945 in `JSON.parse()`. Local development now requires Node.js 26.15.1 or newer.

- [#406](https://github.com/narumiruna/sumire/pull/406) [`781e39f`](https://github.com/narumiruna/sumire/commit/781e39f4a0c971aca805ebdf00b54e283e55313c) Thanks [@narumiruna](https://github.com/narumiruna)! - Update the WebSocket, selector parsing, and file matching dependencies to fix security advisories without downgrading Pi. Match the bundled libcurl-impersonate library to impers 0.1.6 and refresh the Polymarket tool catalog for SDK 0.23.0.

- [#397](https://github.com/narumiruna/sumire/pull/397) [`09068d0`](https://github.com/narumiruna/sumire/commit/09068d0f423f4b83ddedb58aaa0edb03dd49bc45) Thanks [@narumiruna](https://github.com/narumiruna)! - Queue separate questions in private chats and send corrections to the task whose progress message you reply to. Deliver late corrections separately without duplicating a shared answer.

- [#415](https://github.com/narumiruna/sumire/pull/415) [`98a7897`](https://github.com/narumiruna/sumire/commit/98a78974472c9576dc2be10afb5477bf7e9be616) Thanks [@narumiruna](https://github.com/narumiruna)! - Remove the 13 bundled `threejs-*` skills. Three.js project publishing remains available.

- [#398](https://github.com/narumiruna/sumire/pull/398) [`e4dd9fc`](https://github.com/narumiruna/sumire/commit/e4dd9fc5260ac4c98c9196af889bf31042586698) Thanks [@narumiruna](https://github.com/narumiruna)! - Reduce repeated rendering during Three.js previews and report the stage of a timeout. Creators can retry a failed first build by replying to its answer in the same chat and topic. Publishing still requires confirmation.

- [#421](https://github.com/narumiruna/sumire/pull/421) [`517de7c`](https://github.com/narumiruna/sumire/commit/517de7c9eedcdd77bc053d0994d443c94c4b0feb) Thanks [@narumiruna](https://github.com/narumiruna)! - Fix blank Live Canvases when a new public Three.js project starts as a reply to an ordinary bot message. The first verified checkpoint or final now appears at the original link without another reply or confirmation.

- [#419](https://github.com/narumiruna/sumire/pull/419) [`9c95b8b`](https://github.com/narumiruna/sumire/commit/9c95b8b2703bf01677404cb05bd892a74b726eaf) Thanks [@narumiruna](https://github.com/narumiruna)! - Rename the Three.js tools to `threejs_open_canvas`, `threejs_build_project` and `threejs_unpublish_scene`. The bot migrates existing permissions at startup without enabling disabled tools.

## 0.25.0

### Minor Changes

- 7e188ee: Configure one model, thinking level, and set of permissions for all active Telegram chats. Use the Chats table to approve, pause, resume, or revoke access without changing chat history.
  
  Before upgrading to admin schema v6, drain work and replies and back up all state together. Migration pauses approved chats that would gain permissions or change models. Review the shared settings, select a bot model if none is set, and resume only the intended chats. Older images require their matching pre-upgrade backup.

### Patch Changes

- a2f97dd: Show shared 3D scenes without a frame. Put scene details, view controls, and animation controls behind the information button.
- cda5b43: Pan shared 3D scenes by dragging with the right mouse button or two fingers, or by pressing Shift and an arrow key.
- 8c99a44: Click the middle mouse button to reset the view of a shared 3D scene. Scroll the mouse wheel to zoom as before.
- 129a7c0: Restore the 3D worker image build by pinning Vite to a version compatible with the guest lockfile generator. Check the guest dependency install in CI.
- 0508e6e: Update Pi to 1.10 and refresh workspace dependencies. Keep OpenTelemetry on versions compatible with Logfire and retain the existing Polymarket SDK and native curl bundle.

## 0.24.0

### Minor Changes

- 2f18c8a: Add opt-in current-chat/topic attachment search and retrieval tools. Index received and successfully sent Telegram photos/documents, return images to the model, and save original files into the isolated chat workspace without exposing Telegram credentials or file identifiers.

### Patch Changes

- 52f34cc: Use the former `mcp.docker.json` as the bundled `mcp.json`. Docker Compose mounts it at the same container path. Outside Docker, adjust or disable the Docker-only Chrome DevTools entry before first startup. Existing WebUI settings are unchanged.

## 0.23.2

### Patch Changes

- ef09e6d: Edit the original Telegram progress message to show the final text answer. Keep a separate reply as a fallback when the original status cannot be reused.
- 6f0ee04: Keep Taiwan stocks in `/t` replies when TWSE provides only a previous close. Label it as a reference price and omit the percentage change.

## 0.23.1

### Patch Changes

- 1353f8a: Migrate the Firecrawl URL loader to Scrape API v2 and preserve fresh Markdown results by bypassing cached responses.

## 0.23.0

### Minor Changes

- cb56203: Add opt-in Three.js project publishing for authorized private Telegram chats. Review isolated desktop and mobile previews before publishing an interactive project to its dedicated HTTPS site. Publishing, updating, and withdrawing a project do not change the existing JSON scene viewer.
- 69b0918: Expand all scene authoring/read tools with additional primitives, bounded custom triangle meshes, material controls, lights, fog, shadows, and opt-in/pauseable procedural rotation. Preserve existing ownership, revision, publication, CSP, object, and byte limits.
- d297326: Put each MCP server permission and its discovered tools in one collapsible group. Add controls to select or clear a whole group in global permissions or shared defaults without changing chat overrides.
- 73b322d: Publish permanent, interactive Three.js scene links from Telegram, revise scenes from their reply threads, and manage publication in the administration WebUI.
- 86f6343: Send selected, privacy-safe bot error events to Rustrak or another Sentry-compatible project when `SENTRY_DSN` is configured. Keep Logfire logs and traces unchanged.

### Patch Changes

- 70b403d: Pin coding-tool VMs to QEMU so the SDK's `GONDOLIN_VMM` environment variable cannot override the sandbox backend. Reject unsupported `BOT_VM_BACKEND` values at startup.
- 3ed35ad: Update the bot for Pi 1.7, Logfire 0.26, and grammY 1.48 while preserving recovery, MCP discovery, and telemetry. Refresh the Polymarket tool catalog for SDK 0.20.1.
- 6bafa4f: Move the Three.js project worker, artifact validation, and read-only display server to a private workspace. Keep Telegram publishing, running configurations, public links, and stored project state unchanged.
- 5c000db: Group Tool permissions by source, with separate Polymarket and Three.js scene tool groups. Group MCP server permissions by connection state and keep saved names visible when they are not in the inventory.

## 0.22.0

### Minor Changes

- 18b43b1: Run production coding tools and nested CodeMode calls in disposable Gondolin micro-VMs instead of the bot's host environment. Persist only per-chat workspaces, mount approved skills read-only, mediate scoped credentials and HTTPS egress, and close VMs on completion/cancellation. Include a guest image and document breaking host-path compatibility, remaining trusted MCP capabilities, and required real-VM staging validation. For public URLs, use `read_url_content`; the bot no longer offers the host-only `load-url-content` CLI skill.

### Patch Changes

- 3dfc247: Fix Gondolin sandbox startup on ARM64 by packaging the raw Linux kernel that QEMU can boot.
- 7011020: Initialize new Gondolin cache volumes with bot-user ownership so Gondolin can create its TLS cache. Document how to repair existing root-owned volumes without deleting them.
- 0ed0d6e: Remove the unused `load-url-content` CLI skill. URL reading in the bot is unchanged, and the standalone `sumire-url-reader` CLI remains available for debugging.

## 0.21.0

### Minor Changes

- 8427eda: Add an Abort streaming button to live Telegram pending and progress messages, including article-source loading. Reuse chat-wide cancellation with initiator/admin authorization, request-bound stale-button protection, callback polling, and best-effort keyboard cleanup.

### Patch Changes

- 4c12db4: Compact `/t` multi-stock replies into source/currency groups with inline session labels, one Taiwan query-start timestamp and delay warning, and one shared closed details disclosure per message. Keep provider timestamps internal and include all footer/detail content in native message-size limits.
- 057ed5e: Remove the generic quote-delay warning from /t replies while retaining query timestamps, provider timestamps, and source-specific notices in quote details.
- 084ab19: Separate Yahoo extended-hours quotes from dated regular-session statistics, show explicit session states and price baselines, and replace misleading empty OHLCV rows with availability notices. Use the latest daily close as the change baseline when the live quote advances to a later exchange-local trading date, while keeping daily-close fallback prices relative to their preceding candle.

## 0.20.2

### Patch Changes

- 0cbf1e5: Include free Yahoo pre-market and post-market prices in `/t` during provider-reported extended sessions. Show the actual price timestamp, session and possible-delay disclosure, compare against the regular close, and explicitly retain the regular quote when extended data is unavailable without mixing minute and daily statistics.

## 0.20.1

### Patch Changes

- 69374ec: Move the administration frontend to `apps/web` and update the container build and browser checks to use the new path.
- 8aadfb1: Remove repeated administration copy. Keep shared-default summaries compact, show GitHub diagnostics on demand, and display model removal impact and schedule pause warnings when relevant.

## 0.20.0

### Minor Changes

- 64eea46: Add real independent Durable issue sessions, explicit model-analysis consent, bounded restart-safe analysis admission, structured proposal/clarification reports, inert SVG wireframes and version-bound proposal choices. Preserve cancellation, policy revocation, private file cleanup and the boundary against implementation or automatic PR execution.
- fad3d3d: Add an HTTPS Issues MCP for coding agents with OAuth and Sumire Passkey approval. Read issues and screenshots or request write access to rename, close, reopen, and delete issues. Review and revoke OAuth grants in the admin WebUI. Isolate public setup limits, protect pending consent and approved codes, and return OAuth errors to validated callbacks. Protect unsaved WebUI settings and report committed MCP writes without exposing data after token rotation.
- 83f6146: Add a localized Schedule administration page and authenticated, revision-checked APIs for creating, deleting, pausing, and resuming scheduled user-message tasks. Support explicit browser-local execution times and optional fixed repeat intervals, persist bounded scheduling records, and dispatch through the existing Pi Durable registry and Telegram outbox without automatically replaying uncertain attempts. Keep draft destinations in sync with chat access, preserve repeat cadence across clock changes, retry completion writes without rerunning tasks, and honor Telegram cancellation before scheduled submission.
- 1f660c4: Add private visual feedback collection and an Issues workspace, backed by a shared issues package with bounded storage, idempotent submission, and revision-checked management. Agent proposals and PR execution are deferred to subsequent phases.

### Patch Changes

- 0734da3: Update OpenTelemetry dependencies within the range supported by Logfire and
  update the issues workspace to Vitest 5.1.1. Update the Polymarket catalog
  generator to TypeScript 6.0.3 so it can still use the compiler API to check
  that the catalog is current. Builds and type checks still use TypeScript 7.
- 018922d: Format Telegram /help with Markdown sections and bullet lists so commands no longer collapse into a dense paragraph. Simplify and localize descriptions while preserving capability and administrator visibility rules.
- 8d90641: Fix feedback capture/pointer accuracy, exact image-size checks, stalled and uncertain retries, stale issue selections, independent list and attachment recovery, UUID retry canonicalization and SQLite error preservation. Enforce feedback raster limits before PNG inflation and flush bounded-upload 413 responses without resetting the connection.
  
  Keep the issue analysis worker under one owner. Retry metadata reads and file cleanup, and require HTTPS before sending feedback to a model.
- Updated dependencies [0734da3]
- Updated dependencies [64eea46]
- Updated dependencies [fad3d3d]
- Updated dependencies [83f6146]
- Updated dependencies [1f660c4]
- Updated dependencies [8d90641]
  - @narumitw/sumire-issues@0.2.0
  - @narumitw/sumire-pi-polymarket@0.2.8
  - @narumitw/sumire-contracts@0.11.0
  - @narumitw/sumire-imagegen@0.2.4

## 0.19.13

### Patch Changes

- 51276a2: Update Vitest across the workspaces and refresh Playwright, localization, and
  runtime dependencies. Update Logfire and the tracing SDK while keeping the
  OpenTelemetry API at 1.9.1, which both support. Refresh the generated API
  catalogs for Polymarket client 0.20.0. When filtering `listOpenOrders` by
  asset or token, also supply the market condition ID.
- Updated dependencies [51276a2]
  - @narumitw/sumire-contracts@0.10.1
  - @narumitw/sumire-github-notifications@0.2.3
  - @narumitw/sumire-imagegen@0.2.3
  - @narumitw/sumire-pi-polymarket@0.2.7
  - @narumitw/sumire-pi-url-reader@0.7.8
  - @narumitw/sumire-policy@0.5.3
  - @narumitw/sumire-progress@0.3.7
  - @narumitw/sumire-runtime-config@0.2.3
  - @narumitw/sumire-url-reader@0.28.1

## 0.19.12

### Patch Changes

- 9abf7c9: Replace Python Whisper with shared, serial CPU Transformers.js audio inference in
  a killable Node.js child. Preserve caption-first URL loading and bounded text
  results while stopping active audio on cancellation and timeout. Remove the
  `whisperPath` loader option; retain `tiny` as the default model alias and use full
  Hub IDs for model overrides.
  
  Remove PyTorch and openai-whisper from the production image, retain pinned
  yt-dlp/EJS/Deno and FFmpeg, and persist ONNX weights in a separate Transformers
  cache while keeping the old cache for rollback. Update offline native import
  checks and document first-use downloads, fixed limits, and operator verification.
- 0157263: Raise the default URL-loading deadline to 60 minutes, yt-dlp metadata/download budget to 5 minutes, and Whisper transcription budget to 50 minutes for longer audio. Allow 61 minutes for the bot's Codemode host deadline so nested URL loads can finish and clean up. Preserve explicit shorter timeouts, caller cancellation, media size/duration limits, and transcript truncation.
- c6ddf47: Preserve explicit audio failure phases while using the last confirmed stage for
  interruption diagnostics. Correct the URL-loading skill's timeout limits and
  make audio deadline tests deterministic, including child paths with spaces.
  Support English-only Whisper model overrides without multilingual language
  selection or generation options. Keep model-logit detection for multilingual models.
  Include Telegram admission wait and download in the existing audio input deadline.
  Queued timeouts must not download bytes or start inference.
- Updated dependencies [9abf7c9]
- Updated dependencies [0157263]
- Updated dependencies [c6ddf47]
  - @narumitw/sumire-url-reader@0.28.0
  - @narumitw/sumire-pi-url-reader@0.7.7

## 0.19.11

### Patch Changes

- d8b0eac: Select semantic article content before generic HTML output is truncated. Share the same extraction across HTTP, curl, and Playwright so `/f` and `read_url_content` keep article titles and body text instead of spending their source budget on site navigation. Preserve existing limits, network safeguards, non-HTML text, and whole-document fallback.
- Updated dependencies [d8b0eac]
  - @narumitw/sumire-url-reader@0.27.1
  - @narumitw/sumire-pi-url-reader@0.7.6

## 0.19.10

### Patch Changes

- 6acc3ec: Isolate each article request in a fresh native conversation and keep group main stable while replies fork their source checkpoints. Bind foreground and recovered answers, progress, media, and delivery targets to the exact native submission. Migrate legacy session routing without changing chat identity, bound per-chat admission and recovery delivery, and preserve chat-wide cancellation and admitted work on shutdown. Resume retained runs before foreground admission. Wait for restored main work before new main input. Track passive sources and article cancellation before asynchronous lookup. Do not block known final replies on unrelated status sends. Start saved unsent intents when foreground work reopens a chat. Preserve their priority and same-conversation order when recovery overlaps foreground work. Wait for a known unsent reply source before selecting its checkpoint.

## 0.19.9

### Patch Changes

- 9e5ca03: Retry Telegram attachment downloads once after a structured connection-reset error, with a 250 ms delay inside the existing total deadline. Preserve streamed size limits, cancellation, submission order, and existing failure responses without repeating model or delivery work.
- f7acd70: Use privacy-safe structured Logfire events, preserve approved correlation metadata, and report real error outcomes. Cover attachment downloads, media delivery, recovery, startup failures, and bounded local exporter diagnostics without repeating model or transport side effects.
- 143960b: Update the Pi packages to 1.5.2, Logfire Node to 0.23.0, Vite to 8.3.7, and the Polymarket client to 0.18.0. Move Chord type imports to their supported subpaths. Refresh the Polymarket API catalogs, including the new wallet-scoped order actions, and retain TypeScript 6 for the catalog generator compiler API.
- Updated dependencies [143960b]
  - @narumitw/sumire-pi-polymarket@0.2.6
  - @narumitw/sumire-pi-url-reader@0.7.5
  - @narumitw/sumire-progress@0.3.6

## 0.19.8

### Patch Changes

- Updated dependencies [f277bbe]
- Updated dependencies [95443a6]
- Updated dependencies [7ba6a37]
  - @narumitw/sumire-url-reader@0.27.0
  - @narumitw/sumire-pi-url-reader@0.7.4

## 0.19.7

### Patch Changes

- 9f8ddd4: Refresh workspace dependencies, including the Polymarket client, TypeBox, URL-reading libraries, and application tooling.
  
  Generate the Polymarket SDK catalogs with a pinned TypeScript compiler. Include the SDK 0.17.0 activity filters.
- Updated dependencies [9f8ddd4]
  - @narumitw/sumire-pi-polymarket@0.2.5
  - @narumitw/sumire-pi-url-reader@0.7.3
  - @narumitw/sumire-progress@0.3.5
  - @narumitw/sumire-url-reader@0.26.3

## 0.19.6

### Patch Changes

- 58d33ba: Reorganize administration around explicit configuration scopes and separate save operations. Add provider list/detail, model-removal impact review, list-first secrets, shared GitHub connection entry, compact capability lists, and a chat-directory conversation reader. Preserve policy inheritance, read-only inspection, credential boundaries, and draft recovery.
  
  Add optional, revision-bound MCP discovery observations with safe typed outcomes and timestamps. Distinguish untested, successful-empty, failed, and unknown results without granting tool permissions.
- f73b921: Render Telegram progress with a native heading and task list so steps do not merge into one paragraph. Check only completed steps, retain active and blocked markers, and place model/tool activity in a separate footer with escaped literal tool names. Preserve progress history, reply checkpoints, and the existing message-size and Morsel policy.
- 41a8b92: Recover startup with persisted statusNotifications settings left by the reverted Service status feature. Atomically archive the original settings row, retire only that field, and require normal application of a new policy revision without changing other settings, credentials, access decisions, or delivery checkpoints. Keep API validation strict and never restore archived notifications automatically.
- f7f2b37: Share compiled workspace outputs between the container build and production application. Remove redundant application-directory initialization while preserving runtime paths, ownership, and build cache boundaries.
- Updated dependencies [58d33ba]
  - @narumitw/sumire-contracts@0.10.0

## 0.19.5

### Patch Changes

- f8cbc5e: Place /t stock and cryptocurrency quote details in native Telegram disclosure blocks, collapsed by default, while keeping the three-column summary and source footer visible. Preserve full quote content, paragraph boundaries, reply-context projection, and the existing source-length and Morsel delivery policy including hidden text.
- ee644d9: Separate /t quote detail headings, open/high/low values, and volume/bid/ask values into explicit Markdown paragraphs so Telegram clients do not merge soft line breaks into dense text. Preserve the three-column summary, all quote values, compact source footer, and existing delivery policy.
- 324e22d: Render full /t quote details as tables inside the existing default-collapsed disclosures, preserving quote values, precision, and optional bid/ask columns. Move the single source/currency label to the front of each quote and currency group while keeping the three-column summary visible and all hidden content subject to the existing delivery limits.
- 2021f64: Use a mobile-oriented three-column /t quote summary with symbol, current price, and signed percentage change. Move full names and available open/high/low, volume, and bid/ask values below the table without dropping quote details or precision. Remove direction emoji from the narrow summary while preserving source/unit grouping and existing delivery limits. Show each source once in a compact currency/source footer, avoiding repeated source names in detail headings and currency table titles or rows.
- 8456721: Keep /t market-data replies in native Telegram rich messages instead of publishing them to Morsel. Batch oversized results at complete source/instrument boundaries with bounded message and row budgets, preserving tables and collapsed details. Keep the general 1,000-character Morsel policy unchanged for AI replies, progress, and other commands.

## 0.19.4

### Patch Changes

- e5891d7: Render /t stock and cryptocurrency results as compact horizontal Markdown tables with one row per symbol, full names, bold current prices and signed changes with direction icons, and shared currency/source footers. Retain provider precision, optional bid/ask values, missing-value handling, currency quote details, and existing delivery limits.

## 0.19.3

### Patch Changes

- 7399c4b: Update workspace dependencies, including Pi 1.5.0 and Polymarket 0.16.0. Import TypeBox directly, preserve typed string enums with Pi's updated schema helpers, and regenerate the Polymarket catalog with the current TypeScript compiler.
  
  Migrate the bot to Durable conversation observations while preserving progress delivery and the full active transcript. Keep nested tool results in session completion events. Preserve message completion events and direct tool results when a bulk commit exceeds the bounded observation window. Keep literal HTML entity spellings unchanged with the updated Markdown tokenizer.
  
  Update the bundled curl-impersonate library to v2.3.2 with verified Linux archive checksums. This matches the Chrome profiles required by impers 0.1.3.
  
  Back up durable storage before deployment. Pi 1.5 upgrades `pi.live` documents; rollback requires the matching pre-upgrade state.
- 231e983: Use native Telegram Rich Messages for bounded replies, progress edits and recovered delivery. Read incoming rich blocks and structured mentions while retaining the 1,000-character/Morsel policy and reply-checkpoint handling.
- Updated dependencies [7399c4b]
  - @narumitw/sumire-contracts@0.9.2
  - @narumitw/sumire-github-notifications@0.2.2
  - @narumitw/sumire-imagegen@0.2.2
  - @narumitw/sumire-pi-polymarket@0.2.4
  - @narumitw/sumire-pi-url-reader@0.7.2
  - @narumitw/sumire-policy@0.5.2
  - @narumitw/sumire-progress@0.3.4
  - @narumitw/sumire-runtime-config@0.2.2
  - @narumitw/sumire-url-reader@0.26.2

## 0.19.2

### Patch Changes

- 9556051: Preserve Markdown links and literal code in progress messages during tool activity, and retain trailing punctuation when rejecting automatic links.
- 8f9f21d: Render short Telegram replies consistently as native rich text, including Markdown links, emphasis, blockquotes, lists, and language-tagged code blocks. Escape raw HTML and unsafe link destinations, preserve visible reply-checkpoint text, and retain the existing 1,000-character Morsel delivery policy.

## 0.19.1

### Patch Changes

- 0c227d3: Restore the repository to commit 35a2b199b517640c87adbbfd5c12f5c187b454d5. Restore the Node.js container runtime, Docker build layout, URL readers, tests, documentation, and dependency versions from that snapshot. Replace the reverted changesets with this rollback changeset.
- Updated dependencies [0c227d3]
  - @narumitw/sumire-contracts@0.9.1
  - @narumitw/sumire-github-notifications@0.2.1
  - @narumitw/sumire-imagegen@0.2.1
  - @narumitw/sumire-pi-polymarket@0.2.3
  - @narumitw/sumire-pi-url-reader@0.7.1
  - @narumitw/sumire-policy@0.5.1
  - @narumitw/sumire-progress@0.3.3
  - @narumitw/sumire-runtime-config@0.2.1
  - @narumitw/sumire-url-reader@0.26.1

## 0.19.0

### Minor Changes

- e9235ee: Add a read-only Conversation History with saved message content, user-turn groups, loaded-page filters, and responsive Event details. Retain branch inspection and existing object links. Add bounded, ancestry-scoped history API reads and stable entry continuation tokens without changing durable state or starting model work.

### Patch Changes

- Updated dependencies [e9235ee]
  - @narumitw/sumire-contracts@0.9.0

## 0.18.0

### Minor Changes

- 0ca1947: Add WebUI GitHub Device Flow with verified-account confirmation, encrypted paired access/refresh credentials, session-owned cancellation and outcome recovery, and single-flight refresh before authorized shell execution. Preserve manual PATs and existing tool permissions, protect refresh state from generic APIs, and prevent stale credential writes or subprocess dispatch after revocation.
- 825ca3c: Replace Telegram notification recipients with GitHub mention author usernames. Reply on GitHub only to allowed authors who directly mention the account authenticated by GH_TOKEN. Add bounded polling, isolated Pi Durable generation, persisted response recovery, and delivery authorization checks.
  
  Migrate legacy Telegram ID lists to empty GitHub allowlists under admin schema v5. Remove the Telegram notification-reading tool and update the administration page, setup guidance, and compatibility links.
- 316f0d5: Add bounded read-only GitHub notification tools that share the applied encrypted GH_TOKEN with GitHub CLI. Manage private Telegram recipients on a dedicated administration page with validated policy storage, review, application, and conflict recovery. Preserve normal tool permissions for direct and codemode execution.

### Patch Changes

- 506d8bf: Install yt-dlp's matching EJS scripts and default Deno runtime in the production image for YouTube audio extraction. Check both dependencies offline during image builds.
- ffa6896: Refresh managed GitHub credentials before enabled mention polls. Keep disabled-policy and cancellation checks around credential resolution.
  
  Save per-account scan continuations after complete pages. Recheck the saved page boundary before continuing. Restart a moved boundary without advancing the original cutoff. Resume bounded scans after restart and keep the original cutoff until the full scan completes.
  
  Recognize HTML comment delimiters only outside code so literal code does not hide a later direct mention.
- 9a7860e: Keep issue and PR body reply identities stable when unrelated thread activity changes updated_at. Check the bounded comment history for an existing body reply marker.
  
  Skip unavailable sources by structured HTTP status. Keep ordinary delivery failures local to one pending item and retain its saved answer for retry. Preserve access and cancellation checks before later work.
- 76b6b56: Use the applied managed GH_TOKEN for GitHub notifications and replace the generic recipient variable with a dedicated administration page. Store validated recipient IDs in policy settings with review, application, audit, and conflict recovery. Keep private-chat and tool permission checks before and after notification requests.
- f17ecad: Scan five GitHub notifications per operation. Even five PRs with three complete ten-page source histories stay below the existing 200-request limit. Keep the ten-page poll bound, saved page continuations, and outbox delivery. Document the smaller notification batches.
- fab0c1a: Isolate source pagination limits to the affected GitHub thread during mention discovery. Discard its incomplete sources, return a skipped-thread count, and keep other threads and saved replies moving. Preserve all other scan failures and bounded reply-marker checks.
- d411346: Keep native shell execution available when GH_TOKEN is a public variable without OAuth state. Do not inject the variable or ambient GitHub credentials, and keep invalid managed OAuth pairs blocked.
- f999430: 在系統附加指令中註明 Sumire Bot 的公開原始碼儲存庫與連結。
- Updated dependencies [0ca1947]
- Updated dependencies [825ca3c]
- Updated dependencies [ffa6896]
- Updated dependencies [9a7860e]
- Updated dependencies [76b6b56]
- Updated dependencies [316f0d5]
- Updated dependencies [f17ecad]
- Updated dependencies [fab0c1a]
  - @narumitw/sumire-contracts@0.8.0
  - @narumitw/sumire-github-notifications@0.2.0
  - @narumitw/sumire-policy@0.5.0

## 0.17.0

### Minor Changes

- d0ad4cd: Include GitHub CLI in the production image and resolve its GH_TOKEN from administrator-managed encrypted secrets for each shell call after settings application. Reuse the WebUI secret controls with GitHub setup guidance, retain existing tool permissions, and do not inherit host GitHub credentials.

## 0.16.0

### Minor Changes

- 593c3df: Add administrator-managed encrypted runtime secrets and non-confidential variables. Resolve current stored credentials for Morsel, Firecrawl, and explicit MCP bindings after settings application. Add a deny-by-default variable reader and preserve standalone URL-reader environment compatibility. Keep newly discovered MCP tools denied until explicitly approved so credential activation cannot expand permissions.

### Patch Changes

- 9f3bc6c: Rename the host bootstrap encryption setting to ENCRYPTION_KEY. Accept 32-byte keys encoded as 64 hex characters from `openssl rand -hex 32`, while preserving canonical Base64 support for existing encrypted databases. Update reserved-name checks, administration guidance, and setup documentation. Permit explicit deletion of legacy entries whose names become reserved without allowing new values under those names.
- 6e1f5a8: Move the curl-impersonate Docker build script into `scripts/` without changing installation behavior.
- Updated dependencies [9f3bc6c]
- Updated dependencies [593c3df]
  - @narumitw/sumire-runtime-config@0.2.0
  - @narumitw/sumire-contracts@0.7.0
  - @narumitw/sumire-url-reader@0.26.0
  - @narumitw/sumire-pi-url-reader@0.7.0

## 0.15.3

### Patch Changes

- 203d5d3: Update Pi to 1.4.0 and refresh workspace dependencies and development tools. Add explicit Durable document checkpoint policies without changing document identities or fork behavior. Support sleeping tasks in administration inspection and regenerate the Polymarket 0.14.0 SDK catalog.
  
  Pi Durable automatically upgrades SQLite storage to schema version 2. Before deployment, stop the bot and take a consistent state backup. Rollback to Pi Durable 1.3.0 or earlier requires the previous image and matching pre-upgrade state backup.
- 9aefc3b: Include workspace-local production dependencies in the Docker image so bot startup can resolve packages such as `typebox`. Share the assembled application with an offline Docker import check in pull-request CI.
- Updated dependencies [203d5d3]
  - @narumitw/sumire-contracts@0.6.2
  - @narumitw/sumire-pi-polymarket@0.2.2
  - @narumitw/sumire-pi-url-reader@0.6.3
  - @narumitw/sumire-progress@0.3.2
  - @narumitw/sumire-url-reader@0.25.3

## 0.15.2

### Patch Changes

- 66bfb7c: Rename the bot instructions to `instructions/APPEND_SYSTEM.md` and append them to Pi's default system prompt instead of replacing it. Preserve persona rendering and per-chat skill selection.

## 0.15.1

### Patch Changes

- 3090186: Read current local provider authentication for the admin inventory instead of an uninitialized runtime cache. Preserve configured status after restart for saved API keys, OAuth credentials, environment credentials, and custom providers without refreshing tokens or generating model output.
- Updated dependencies [9377d61]
  - @narumitw/sumire-policy@0.4.1
  - @narumitw/sumire-contracts@0.6.1

## 0.15.0

### Minor Changes

- 0e1496e: Add experimental Codex OAuth image generation with bounded image validation, explicit chat tool approval, and durable Telegram photo/document delivery with partial-delivery recovery.

### Patch Changes

- 9731d9a: Upload generated images directly before processing explanatory text or Morsel publication. Preserve confirmed image receipts so text delivery failures and recovery do not generate or upload images again.
- b5fa6fc: Fix imagegen tool availability after restart by reading Pi's non-secret credential metadata instead of an uninitialized auth snapshot. Preserve effective chat permissions and recheck asynchronous authorization before generation and delivery. Add optional capability diagnostics to the authenticated inventory, show provider requirements separately from policy in the WebUI, and log imagegen availability, permission, and installation without credentials or prompts.
- Updated dependencies [0e1496e]
- Updated dependencies [b5fa6fc]
  - @narumitw/sumire-imagegen@0.2.0
  - @narumitw/sumire-contracts@0.6.0

## 0.14.0

### Minor Changes

- 7648df0: Show Durable relationships in an expandable tree and inspect recorded message text, thinking, tool arguments, and tool results. Keep collection reads metadata-only, bound explicit content reads, and show incomplete data without exposing image bytes or protocol fields.
  
  Apply a shared Radix sand/teal workspace to all eight production Admin pages. Add consistent navigation, headers, touch targets, structured facts, permission tables, and responsive chat, MCP, and provider inspectors while preserving drafts, authentication, protected values, and separate save scopes. Keep Durable content first with retained mobile expansion and focus, accessible record colors, independent detail sizing, and secondary history, raw collections, metadata, and JSON views.
- 6ea8d02: Add skill management to the administration WebUI with discovered descriptions, global availability, shared defaults, and per-chat inheritance or explicit selections. Apply selected skills to each chat’s prompt without changing tool access. Preserve existing policy data and manual removals through persistent first-seen skill registration.

### Patch Changes

- 5ce8fc3: Allow `faccessat2` in the Chromium seccomp profile to restore startup with current ARM64 container runtimes while retaining the deny-by-default policy and browser sandbox. Recreate the container to apply security policy file changes and wait for its healthcheck before reporting deployment success.
- Updated dependencies [7648df0]
- Updated dependencies [6ea8d02]
  - @narumitw/sumire-contracts@0.5.0
  - @narumitw/sumire-policy@0.4.0

## 0.13.0

### Minor Changes

- 8072e66: Add shared stored-directory search and exact chat metadata lookup. Let Durable select chats directly with history-safe URLs, then show persisted conversation selection and bounded task history before compact object inspection. Preserve the inspected conversation across tab changes, approved raw metadata, manual refresh, per-block read times, draft protection, and read-only session ownership.
- 4db4191: Add a read-only, chat-scoped Pi Durable Inspector for already loaded sessions. Show bounded object metadata and approved document projections with authenticated reads, query-bound pagination, and lifecycle-safe storage leases. Inspection does not load chats, change durable state, or start model/tool work.

### Patch Changes

- 8072e66: Preserve observed chat names and types across startup, imports, partial updates, and delayed access approvals. Persist group renames and complete private display names without changing access policy or loading sessions. Show unknown names separately from metadata read states.
- 55bbe3e: Group the bot durable integration by responsibility and separate response recovery, event translation, and transcript helpers from the session adapter without changing storage formats or runtime behavior.
- abcc490: Use Pi Durable's native coding tools and codemode journal with live execution guards, persistent host deadlines, historical store migration, and safe settlement of interrupted legacy tasks. Preserve Telegram delivery and MCP namespace aliases.
- Updated dependencies [8072e66]
- Updated dependencies [4db4191]
  - @narumitw/sumire-contracts@0.4.0

## 0.12.3

### Patch Changes

- b0384ec: Update dependencies and restore compatibility with Pi 1.3 and TypeScript 7. Preserve durable tool output, MCP namespace discovery, and API generation. Remove lint, install, build, and experimental passkey warnings.
- Updated dependencies [b0384ec]
  - @narumitw/sumire-contracts@0.3.1
  - @narumitw/sumire-pi-polymarket@0.2.1
  - @narumitw/sumire-pi-url-reader@0.6.2
  - @narumitw/sumire-policy@0.3.1
  - @narumitw/sumire-progress@0.3.1
  - @narumitw/sumire-url-reader@0.25.2

## 0.12.2

### Patch Changes

- 1823bd5: Use the shared policy resolver in the administration editor, replace the bot's legacy session representation with explicit checkpoint and passive-context operations, and share MCP revision transactions and market batch-result handling without changing external behavior.
- 5193918: Report safe, structured URL failure reasons across Telegram article loading, URL tools, and diagnostic logs. Preserve caption and audio fallback failures, confirm media duration limits from bounded metadata, and distinguish phase timeouts, missing tools, source refusal, and unknown failures without exposing upstream text or credentials.
- Updated dependencies [5193918]
  - @narumitw/sumire-url-reader@0.25.1
  - @narumitw/sumire-pi-url-reader@0.6.1

## 0.12.1

### Patch Changes

- e669516: Simplify the durable session contract, remove retired model and OAuth wiring, and share media admission control without changing Telegram or WebUI behavior.

## 0.12.0

### Minor Changes

- 2798cbf: Bundle public Polymarket tools in each bot chat's Pi Durable session, with the existing capability policy, isolated handles, replay-unsafe network execution, and client cleanup. Include the package in dependency builds and production Docker resources. Trading remains disabled.
- 2798cbf: Require Node.js 26 or newer across all workspaces. CI, release workflows, and Docker stages now use Node.js 26. Node.js versions below 26 are no longer supported.
- 6ed89a5: Remove the Miyu CNA news tool, its Telegram integration, and its workspace package.

### Patch Changes

- 3875f5d: Enable first-seen public Polymarket tools in global and default chat permissions, like other built-in tools. Preserve manual removals and explicit chat overrides.
- d99a168: Keep new Polymarket capabilities denied until administrator approval. Reject delegated Perps credentials in tool requests and show only the new-session request schema. Keep at most ten full-output files per runtime and remove them on disposal. Check the Node.js baseline only for directories with workspace manifests.
- Updated dependencies [2798cbf]
- Updated dependencies [2798cbf]
- Updated dependencies [369adbd]
- Updated dependencies [d99a168]
- Updated dependencies [c1fd21a]
  - @narumitw/sumire-pi-polymarket@0.2.0
  - @narumitw/sumire-contracts@0.3.0
  - @narumitw/sumire-policy@0.3.0
  - @narumitw/sumire-login@0.2.0
  - @narumitw/sumire-progress@0.3.0
  - @narumitw/sumire-url-reader@0.25.0
  - @narumitw/sumire-pi-url-reader@0.6.0

## 0.11.1

### Patch Changes

- 61fc250: Group tools by explicit inventory source in compact, accessible sections. Add bulk expansion controls and per-user local expansion preferences without changing permissions. Expose built-in tool metadata separately from the combined inventory.
- Updated dependencies [61fc250]
  - @narumitw/sumire-contracts@0.2.2

## 0.11.0

### Minor Changes

- 8cfb372: Add a standalone Pi CNA news tool that mentions miyuyo_bot in a host-bound Telegram group and matches its direct reply. Expose the tool only with confirmed Miyu membership, and recheck membership before sending. Connect the tool to bot startup, per-input tool refresh, authorized Telegram transport, and reply routing.

### Patch Changes

- c89e4e6: Require Miyu to be a group administrator before offering or sending plain-mention CNA news requests. Reject normal and restricted members, and document the required Telegram delivery settings.
- d684efd: Consume known Miyu replies after tool-only revocation. Defer optional membership checks until input preparation or background recovery so idle historical sessions do not delay polling startup. Include the Miyu workspace in both CI path filters.
- 0b5ad82: Stop polling intake before sending the shutdown notice. Reject queued inputs cancelled during tool refresh. Consume matching non-text and late Miyu reply parts without starting another model turn, using a bounded recent-request index.
- ae28992: Enable first-seen built-in and MCP tools in global and shared-default permissions. Preserve manual removals, explicit chat overrides, server gates, and chat access. Track registered names persistently and record automatic grants in the audit log. Keep startup available when permission lists are full. Register MCP names before authorization, but count only allowed tools against the runtime metadata limit.
- 0f18d65: Notify the configured Telegram administrator after bot startup and before graceful shutdown. Bound notification requests to five seconds and log failures without blocking the lifecycle.
- Updated dependencies [0b5ad82]
- Updated dependencies [ae28992]
- Updated dependencies [8cfb372]
  - @narumitw/sumire-pi-miyu-cna-news@0.2.0
  - @narumitw/sumire-policy@0.2.1
  - @narumitw/sumire-contracts@0.2.1

## 0.10.1

### Patch Changes

- d97aaab: Rename the URL library and CLI to `@narumitw/sumire-url-reader` and `sumire-url-reader`, and rename the Pi integration to `@narumitw/sumire-pi-url-reader`. Move both URL skills into the Pi package and resolve the CLI through its declared library dependency. Update bot imports, Docker stages, and CI paths. Keep `read_url_content`, skill names, loader behavior, and source metadata unchanged. Hosts must update package imports and use the Pi package's `urlReaderSkillsPath` instead of the former skill path exports.
- 0bd4846: Extract shared management API contracts and policy schemas and rules into private workspace packages. Remove administration frontend imports of bot source, and update dependency builds, Docker stages, and CI.
- Updated dependencies [d97aaab]
- Updated dependencies [0bd4846]
  - @narumitw/sumire-url-reader@0.24.0
  - @narumitw/sumire-pi-url-reader@0.5.0
  - @narumitw/sumire-contracts@0.2.0
  - @narumitw/sumire-policy@0.2.0

## 0.10.0

### Minor Changes

- cff5f69: Clarify administration save scopes and chat readiness, add guided MCP patch editing and redacted change previews, and provide filtered, grouped audit history with accessible controls.
  
  Keep MCP previews consistent with saved transports, clear audit errors after query recovery, and bind model-list check results to the checked endpoint settings.

### Patch Changes

- 5e2fc04: Centralize global and shared-default tool permissions with retained-selection warnings. Separate MCP connections, replace duplicate Defaults editors with saved/draft summaries, and clarify the all-chat override reset. Preserve authorization rules, drafts, legacy section links, and separate saves.
- b507a83: Extend administrator sessions to seven idle days and 30 days total, including the session cookie lifetime.

## 0.9.0

### Minor Changes

- 426f3d7: Add a Passkey-authenticated Radix administration interface with persistent chat policies, model provider management, MCP configuration, audit records, and HTTPS deployment guidance. Expose the shared bounded public-network helpers for provider requests. Add the private administrator-only `/admin` command to open the WebUI before chat approval. Use administrator-only first-passkey setup links, browser-bound WebAuthn challenges, and a state migration that revokes old Telegram sessions. Remove Telegram Web Login credentials. Add searchable provider and model setup, supported authentication dialogs, capability badges, explicit default selection, and separate custom endpoint controls. Load saved default and chat models into provider setup without promoting chat overrides to a shared default. Keep blank bind hosts on loopback, import valid MCP entries independently, use the runtime working directory for MCP probes, and apply the latest concurrent policy revision. Add revision-checked MCP deletion with confirmation and capacity recovery, block stale MCP startup after policy changes, ignore unused admin ports while the WebUI is disabled, and report unsupported imported thinking levels without failing the shared policy.
- 9f3168d: Remove environment-based chat authorization and require `BOT_ADMIN_ID` plus the SQLite administration policy for all bot admission, restored work, model access, and tools. New databases deny all chats until explicit WebUI approval. Existing permissions, revocations, Passkeys, sessions, and historical access reviews remain unchanged.
  
  This is a breaking bootstrap change for the pre-1.0 bot: `BOT_WHITELIST` is ignored, WebUI administration cannot be disabled, and Stage 1 reconciliation must be accepted before upgrade. Remove reconciliation mutation endpoints and UI controls while retaining read-only historical reports on the Audit page.
- 9f0d16c: Add `/allow` links for explicit Passkey-authenticated chat approval, with short-lived hash-only requests, atomic policy updates, and review of existing environment allowlist IDs without restoring revoked access. Upgrade administration SQLite state to schema version 3; rollback requires a matching pre-upgrade backup.

### Patch Changes

- 0ad0784: Exclude model-only and hidden tools from codemode access logs and prompt metadata with the same filter used by execution. Keep MCP discovery recovery available after a connection failure without treating missing tools as proof of missing authorization. Report MCP connection failures separately from permission limits when codemode is disabled.
- a14a8d8: Give the model each chat's authorized tool list and explain how to request missing access instead of treating skills as executable tools. Log the actual per-chat tool loadout for diagnosis.
- 39677b1: Add the Sumire GitHub repository link to the Telegram `/help` response.
- 8f94f1b: Remove Telegram model selection, thinking controls, and login commands in favor of the administration Web UI. Keep protection against pasted legacy OAuth callbacks and discard retired login command arguments before model input. Enable local passkey setup at localhost when BOT_ADMIN_ID is set and ADMIN_ORIGIN is empty. Require existing model credentials when the Web UI is unavailable.
- e9f5653: Rename the URL-reading tool from `load_public_url` to `read_url_content`. Update bot instructions, skills, documentation, and tests to use the new name. No legacy alias is registered; update direct calls, codemode scripts, and tool allowlists. Existing bot permissions are not transferred automatically: authorize the new name globally and in the effective chat policy through the Web UI.
- 83a2765: Remove the blocked reason field and preserve legacy reasons in step text, including interrupted durable calls. Show Telegram progress steps with current activity and tool names. Reuse long-message notices for activity edits, keep complete inline progress when activity does not fit, report each model turn, and enforce both grapheme and absolute text size limits.
- 82b3428: Identify model validation conflicts by settings scope and model. Add inline model warnings and a confirmed action to make all chats inherit shared defaults without changing access or enabled switches.
- 48a5fab: Share bot URL loader configuration between article preloading and Pi tools. Make YouTube caption extraction explicit in the tool description and require a current tool failure before reporting unreadable captions. Add offline caption-loading and Pi tool-loop regression tests.
- 5dfb275: Log the assembled startup instructions through the redacted logger with their hash and base tool names. Strengthen URL instructions to require current source evidence, retry after unsupported earlier claims, and disclose truncated content.
- Updated dependencies [426f3d7]
- Updated dependencies [9f3168d]
- Updated dependencies [8f94f1b]
- Updated dependencies [e9f5653]
- Updated dependencies [83a2765]
- Updated dependencies [48a5fab]
  - @narumitw/sumire-url-content@0.23.0
  - @narumitw/sumire-login@0.1.2
  - @narumitw/sumire-url-tool@0.4.0
  - @narumitw/sumire-progress@0.2.0

## 0.8.0

### Minor Changes

- a04c93d: Enable administrator-configured MCP servers by default and remove BOT_MCP_ENABLED. Disable servers through mcp.json instead; MCP configuration is now always required at startup.
- 47cedbf: Limit Bot environment configuration to BOT_TOKEN, BOT_WHITELIST, BOT_ADMIN_ID, FIRECRAWL_API_KEY, OTTER_TOKEN, LOGFIRE_TOKEN, and MORSEL_API_KEY. Ignore former runtime switches and limits in favor of fixed defaults, enable channel image input by default while preserving explicit channel authorization, and retain Docker workdir/state separation without BOT_WORKDIR. Run npm startup scripts from the repository root with only its .env file.
- fef305e: Add opt-in administrator-configured MCP tools through Pi's public MCP client, with codemode discovery, per-chat connection and process lifecycle, bounded/redacted results, and replay-unsafe durable execution. Document desktop and container Chrome requirements and provide a live production-image smoke. Enforce discovery budgets while consuming pages, reject stale wrapper generations, redact custom auth headers, and keep raw protocol definitions separate from credential-safe presentation. Bind nested tasks to selected wrapper generations, preserve result envelopes during redaction, and support empty opaque pagination cursors. Exclude skipped configurations from server-name collisions and recognize SSE media types case-insensitively while preserving per-event and non-SSE body limits. Keep notification SSE GET bodies transport-owned with bounded header waits, and normalize fractional server timeouts once to positive integer milliseconds. Release finite-response deadlines and reader locks promptly, bound configuration reads before allocation, and commit per-server redaction credentials only after full acceptance. Match credential names without arbitrary substrings, reject query credentials, and cap server names/counts to prevent metadata and connection amplification. Synchronize stale-handle regression coverage with replacement publication. Trim authorization payloads, bound and cache wildcard exposure matching, await initial discovery, enforce post-redaction metadata limits, clean abandoned process homes on recovery, and stop continuous tool-list refreshes. Bound credential counts/bytes and use a single-pass literal redactor, separate initialization from discovery deadlines, and retain cancellation through result shaping and private file writes.

### Patch Changes

- 63ec69f: Support Pi 1.1.0 tool guidelines in the durable codemode loadout and update codemode test doubles.
- 87518ea: Enable native Pi codemode in every chat session, with or without MCP servers. Remove the BOT_CODEMODE_ENABLED switch while preserving host-owned timeouts, cancellation, and model-only tool boundaries.
- 205038b: Change the default bot model to openai/gpt-6.1-sol.
- 0cbda8e: Align Docker Chromium installation with the locked Playwright version and launch Chrome MCP through an explicit headless container configuration. Use Playwright's recommended non-root Docker seccomp profile to retain Chromium's sandbox, and verify both browser paths without smoke-only argument overrides. Smoke checks select only configured default targets, tolerate customized server sets, and fail clearly for missing, disabled or invalid requested servers.
- 2536bdf: Redact decoded Basic-auth credential pairs, usernames and passwords from MCP metadata and results while preserving wire headers and enforcing existing credential budgets. Match short derived components at Unicode boundaries so unrelated schema vocabulary and result words remain intact; explicit credentials retain substring matching.
- 70fb7b4: Prevent settings UI warning floods by ignoring concurrent button clicks, skipping identical edits, honoring Telegram rate-limit cooldowns, and separating settings failures from delivery errors with metadata-only logging.
- 187c5ab: Remove the Telegram /ask command. Use mentions or replies in groups and direct messages in private chats instead.
- 1059da4: Delegate every automatic URL load to the existing url-content source selection and fallback chain, including bot tool calls and article sources. Remove built-in-first routing, warning-text matching, and host exceptions from url-tool. Keep built-in extraction as an explicit override and preserve validation, deadlines, cancellation, output bounds, and attempt metadata. Pass the host's scheme policy through the one-shot API and reusable client so local redirects cannot bypass an HTTPS-only restriction; apply the same policy to reported Firecrawl final targets.
- Updated dependencies [22bd32a]
- Updated dependencies [1059da4]
  - @narumitw/sumire-url-tool@0.3.4
  - @narumitw/sumire-url-content@0.22.4

## 0.7.0

### Minor Changes

- bf31c56: Use Pi Durable for fresh Telegram conversations with per-chat SQLite storage, persisted reply forks, progress and codemode state, and recovery of pending response delivery after restart. Preserve shared OAuth, image-capable coding tools and URL defenses; do not import legacy AgentSession transcripts or automatically replay interrupted unsafe tools. Durably order passive group context before later addressed inputs, release idle recovery-only databases, stop polling startup when shutdown interrupts recovery, and retain empty-answer and failed-turn fallback delivery until acknowledgement.

## 0.6.0

### Minor Changes

- 4d9818f: Add per-chat Telegram /model and /thinking commands with paginated inline model selection, supported thinking levels, direct arguments, and Pi session restoration. Prefer exact provider/model references over colliding bare IDs and preserve current choices across reply-tree branches and restart, wait for reset cleanup before replacement-session operations, and allow authenticated non-OpenAI models to bootstrap chats. Remove Sumire-owned OPENAI_BASE_URL, OPENAI_API_KEY, and OPENAI_MODEL settings in favor of Telegram /login and /model, while leaving Pi-native credential and environment discovery unchanged.
- 41638e1: Remove OPENAI_AUTH_MODE and support API keys and shared OAuth credentials together through Pi's native OpenAI Responses provider on the official endpoint. Prefer stored credentials over the configured key, enable admin-only private /login alongside API-key use, and keep custom OpenAI-compatible endpoints API-key-only. Preserve Pi-owned persistence and refresh without silent key fallback after OAuth failure.

### Patch Changes

- a55f74f: Add opt-in native Pi codemode with a host-owned script deadline while preserving existing tool permissions, cancellation, and branch-aware state. Initialize SDK extensions before delivering a session, and keep progress and channel image reads model-only so nested orchestration cannot lose their state or image blocks.
- 5d65e55: Enable the final generic Firecrawl fallback by default for URL tool and /f source loading, and remove BOT_URL_FIRECRAWL_FALLBACK_ENABLED. The fallback still skips requests without FIRECRAWL_API_KEY or enough remaining time.
- 35ef553: Bundle checksum-verified libcurl-impersonate in the Docker image and verify Chrome fingerprint compatibility offline so URL loading no longer uses unsupported system libcurl impersonation.
- 7d2c960: Explain only the unmet Telegram /login conditions in the running bot's settings. Distinguish custom endpoints, missing explicit admin whitelist entries, and an unavailable login service despite eligible settings without exposing endpoint values or credentials.
- Updated dependencies [a55f74f]
  - @narumitw/sumire-progress@0.1.3

## 0.5.0

### Minor Changes

- 9011460: Index new images from explicitly allowlisted Telegram channels without starting Pi or posting to the channel. Add an opt-in `read_image` tool so Pi can list and read indexed channel images on demand during authorized conversations.
- a0dd83e: Add a reusable Pi OAuth login package and an admin-only private Telegram `/login`. Support shared OpenAI subscription authentication through Pi's native Responses provider, with persistent credentials, cancellation, timeout, and authentication input interception. Preserve the existing API-key/OpenAI-compatible mode.

### Patch Changes

- 4836744: Add an optional Telegram admin user ID, expose the sender role to Pi per message, and show admin status in `/id`.
- d914527: Prevent slow URL attempts from starving automatic fallback, prefer fast browser extraction, and share a total deadline across validation and built-in/source-aware loading. Article preloading now uses its configured budget and displays a reusable status before fetching. Preserve safe timeout/cancellation diagnostics and bound cleanup waiting. Add an opt-in final Firecrawl fallback, with streamed response limits and reported-target validation, without enabling external costs merely because an API key exists.
- 420d4df: Reuse independent workspace build layers and npm, pip, and apt download caches in Docker builds. Isolate Chromium downloads and torch installation, exclude test inputs from the build context, and persist intermediate container build layers in GitHub Actions cache.
- b0ff41f: Avoid initializing impers while loading shared URL loaders, and provide system libcurl in the Docker image without relying on a runtime download.
- 04beab6: Keep group passive context before the next user turn and disable Logfire's HTTP auto-instrumentation so raw request URLs cannot leak the Telegram bot token into traces.
- b40c95a: Keep typebox in the production image and smoke-test bot startup imports during the Docker build.
- 76a74e4: Install Git, OpenSSH client tools, and CA certificates in the bot runtime image so coding tools can clone repositories and generate SSH keys. Verify tool availability as the non-root bot user during the image build.
- caba261: Show every reported progress step, including completed ones, and keep the last snapshot alongside the final Telegram answer.
- a4443be: Run Pi tools and the bot user home in a dedicated `/workdir` volume so image-managed code under `/app` updates on rebuild.
- 5b7a634: Update Pi dependencies to 0.99.1, Vitest to 5.0.3, taiwan-exchange-rates to 0.2.1, and fast-xml-parser to 5.11.2, and refresh the dependency lockfile. Align the bot's session interface with Pi's steering and follow-up return types.
- 93b032c: Update Pi dependencies to 1.0.0, Biome to 2.5.15, and Node.js type definitions to 26.6.4, and refresh the dependency lockfile.
- 2709cfb: Update Pi dependencies to 1.0.2 across all workspaces, update the bot's Otter CLI to 0.3.1 and Logfire Node to 0.18.27, and refresh the dependency lockfile.
- 5cb94f8: Update Pi and other workspace dependencies, including the dependency lockfile.
- Updated dependencies [d914527]
- Updated dependencies [b0ff41f]
- Updated dependencies [b40c95a]
- Updated dependencies [a0dd83e]
- Updated dependencies [5b7a634]
- Updated dependencies [93b032c]
- Updated dependencies [2709cfb]
- Updated dependencies [5cb94f8]
  - @narumitw/sumire-url-content@0.22.3
  - @narumitw/sumire-url-tool@0.3.3
  - @narumitw/sumire-progress@0.1.2
  - @narumitw/sumire-login@0.1.1

## 0.4.1

### Patch Changes

- 65ad21a: Enable Pi's native read, bash, edit, and write tools in every bot session, remove the coding-tool opt-in flag, and require a non-empty Telegram whitelist before starting sessions. Make the URL-content CLI skill available by default.
- cb6d47c: Show Pi model and tool activity in the Telegram pending reply when no structured progress has been published, while keeping structured progress visible when available.
- Updated dependencies [65ad21a]
  - @narumitw/sumire-url-content@0.22.2
  - @narumitw/sumire-url-tool@0.3.2

## 0.4.0

### Minor Changes

- b64107b: Enable local yt-dlp and Whisper transcription for YouTube and Reels in the production image, and transcribe bounded Telegram voice and audio inputs before submitting untrusted transcript context to Pi. Canonicalize video URLs passed to yt-dlp and ignore user CLI configuration.

### Patch Changes

- f71efc8: Bundle the URL-content CLI skill as a local Pi package resource, and load it in the bot only when coding tools are enabled.
- fef1294: Remove non-visible scripts, styles, noscript blocks, and templates before generic HTML-to-Markdown conversion so bounded public URL output contains readable page content instead of page assets.
- 4e308b7: Send a pending Telegram reply before submitting to Pi, replace it with structured progress when available, and edit the same reply with the final result or cancellation.
- c635709: Keep Telegram, URL loading, delivery, and Morsel operations running when Logfire span instrumentation fails, without repeating an operation or hiding its error.
- ee957b0: Keep replies to in-flight Telegram status messages out of Pi context even when media preparation finishes after the original response.
- 8bca8e1: Load explicit `/f` source URLs concurrently before asking Pi to write the article, avoiding repeated model/tool round trips while keeping URL safety limits and publication behavior.
- 1142faf: Trace Telegram requests, Pi turns, URL loads and Morsel delivery with correlated, content-free metadata. Record Pi tool and model lifecycle events, and instruct the agent to load the current URL before answering URL-only messages.
- aa6345b: Verify Threads share links against post metadata before returning content, preserve safe loader diagnostics, and attribute Firecrawl API errors correctly.
- Updated dependencies [f71efc8]
- Updated dependencies [fef1294]
- Updated dependencies [1142faf]
- Updated dependencies [b64107b]
- Updated dependencies [aa6345b]
  - @narumitw/sumire-url-content@0.22.1
  - @narumitw/sumire-url-tool@0.3.1

## 0.3.0

### Minor Changes

- f573945: Add Frankfurter v2 daily reference mid-rates to `/t` fiat queries while retaining Bank of Taiwan cash and spot quotes for TWD pairs.

### Patch Changes

- 7746613: Load the bot system prompt from `instructions/SYSTEM.md` and move its persona to `instructions/SOUL.md`.

## 0.2.1

### Patch Changes

- f9e8c5c: Bundle the Otter expense-management skill and pinned CLI so trusted, allowlisted bot sessions can manage Otter data with an environment-provided token.

## 0.2.0

### Minor Changes

- f144782: Expand `/t` fiat exchange-rate queries to accept compact or separated currency pairs, including reverse and TWD-derived cross rates such as `TWDJPY` and `USD/JPY`.
- 7e0e03b: Add `/f` article rewriting for direct, replied, URL, image, and document input. Route the request through Pi's existing session and input pipeline, then publish the generated Taiwan Traditional Chinese article to Morsel and reply with its URL.

### Patch Changes

- 10f1f02: Include a sanitized, bounded failure reason in the Telegram notice when a required Morsel publication fails.

## 0.1.4

### Patch Changes

- be660f2: Add allowlisted exact loader selection to `load_public_url`, backed by reusable explicit URL content chains that retain public-target validation, deadlines, cancellation, admission limits, and bounded output.
- Updated dependencies [be660f2]
  - @narumitw/sumire-url-content@0.22.0
  - @narumitw/sumire-url-tool@0.3.0

## 0.1.3

### Patch Changes

- 22806b5: Bundle a `load-public-url` skill with the URL tool Pi package and bind it to direct extension-factory loads so agents, including the Sumire bot runtime, get source-aware URL-loading guidance alongside the tool.
- f4d1606: Add an explicit, allowlist-gated opt-in for Pi's `read`, `bash`, `edit`, and `write` tools in Telegram agent sessions and document their runtime security boundary.
- d416c5f: Add bounded public Threads post extraction that verifies canonical metadata and returns the decoded author and post body instead of the Threads application shell.
- c71e69b: Show the first structured progress snapshot instead of a generic pending reply, and send progress-free answers directly.
- Updated dependencies [ced9e34]
- Updated dependencies [22806b5]
- Updated dependencies [d416c5f]
  - @narumitw/sumire-url-content@0.21.0
  - @narumitw/sumire-url-tool@0.2.2

## 0.1.2

### Patch Changes

- 992a4e5: Require every Telegram text reply and edit over 1000 Unicode characters to publish its complete content to Morsel, including AI answers, commands, and progress updates. Enforce the limit regardless of rich-tool mode or higher legacy thresholds. Send only a short failure notice when publication is unavailable, without falling back to inline long text or recording a successful answer checkpoint.
- Updated dependencies [6765dcf]
  - @narumitw/sumire-progress@0.1.1
  - @narumitw/sumire-url-content@0.20.1
  - @narumitw/sumire-url-tool@0.2.1

## 0.1.1

### Patch Changes

- bde8fbb: Add an AnyDoc worker loader for public Office, OpenDocument, RTF, EPUB, and CSV URLs, with explicit AnyDoc support for remote PDFs. Preserve existing source-specific plans and route known document URLs past the built-in HTML loader. Share isolated, abortable native conversion with Telegram attachments, enforce download/output limits, and keep hosted OCR disabled.
- c0abc91: Add a dedicated Google Docs loader that exports public documents as bounded plain text while preserving tab and resource-key parameters. Route Google Docs links directly to it instead of fetching editor HTML, reject login pages and unsafe redirects, and preserve source error details.
- 07e0204: Retry Telegram polling failures at a fixed five-second interval instead of allowing exponential delays to stall recovery. Route rate-limited outage warnings, recovery messages, and fatal errors through secret-redacted logging without grammY's raw token-bearing console output.
- Updated dependencies [bde8fbb]
- Updated dependencies [c0abc91]
  - @narumitw/sumire-url-content@0.20.0
  - @narumitw/sumire-url-tool@0.2.0

## 0.1.0

### Minor Changes

- 2c76dfb: Add a repository-owned Pi progress package and show its structured multi-step state in the Telegram pending reply.
- 7f27042: Add the `/t` command for Yahoo Finance and Taiwan securities (including letter-suffixed TWSE/TPEX codes), MAX cryptocurrency markets, and Bank of Taiwan exchange rates. Validate candidates against listed MAX markets and fall back to Yahoo Finance for unlisted symbols or failed catalogue requests, retaining the original MAX error when an unavailable catalogue has no successful fallback. Preserve partial results and report provider outages separately from missing data, including batches with both unmatched symbols and failed requests. Keep Yahoo candle fields aligned and omit missing fields instead of backfilling from older sessions.
- 9b5f569: Add bounded Telegram document conversion and native Pi reply-tree routing. Package the safe `load_public_url` agent tool as `@narumitw/sumire-url-tool`; URL loading is agent-driven, without Telegram prefetch routing or pending URL state. Preserve finishing response checkpoints before branch navigation, reject stale submissions after reset, wait for pending reply-index writes before lookup, and hold document admission capacity from before download until child processes close, with atomic permit handoff to queued work. Make `/cancel` invalidate pending document input and suppress late results without resetting Pi history. Route `/ask` replies through the same bounded media-input pipeline so the agent receives replied document content.

### Patch Changes

- da8c738: Rename the TypeScript bot workspace and deployment service to Sumire.
- Updated dependencies [2c76dfb]
- Updated dependencies [9b5f569]
  - @narumitw/sumire-progress@0.1.0
  - @narumitw/sumire-url-tool@0.1.0
