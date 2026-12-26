# WebUI

All approved, unpaused Telegram chats use **one bot model, thinking level, and set of tool, skill, and MCP server permissions**. Use **Chats** for access, not individual settings. Review shared permissions before approving a chat or resuming one that was paused.

**Upgrading?** Read the [admin schema v6 procedure](#upgrade-to-admin-schema-v6) before starting the new image. The migration invalidates pending work and can pause approved chats.

The bot serves the administration frontend and API from one origin. The frontend uses React, Radix Themes, Radix Primitives, Radix Colors, and Radix Icons.

## Interface language

Use the globe menu in the upper-right corner of the sign-in screen or **Language** in the sidebar to select **English**, **正體中文**, or **日本語**. The selection takes effect without reloading the page or discarding editor drafts. It changes presentation only and does not save or apply service settings.

The WebUI saves an explicit choice in this browser. On the first visit, it uses the first supported browser language or falls back to English. If browser storage is unavailable, selection still works for the current page. At narrow widths, open **Sections** to access the selector.

Chat names, messages, tool output, provider metadata, skill descriptions, server diagnostics, and raw JSON remain in their original language. Technical IDs, API values, URLs, and saved policies do not change. Telegram bot messages are not part of this setting.

The WebUI bundles its translation catalogs. Changing language does not fetch them or remount editors.

When adding a label, update the matching JSON feature file in all three directories in [`apps/web/src/locales/`](../apps/web/src/locales/). The [catalog tests](../apps/web/src/i18n.test.ts) check key coverage, plural forms, and interpolation fields.

Add presentation text through the typed `t()` helper in `apps/web/src/i18n.ts`; keep protocol and policy identifiers outside the catalogs. Keys remain flat dotted strings, such as `app.actor`. Use `{{name}}` placeholders in catalog strings and pass values with `t("app.actor", { actor: name })`. Use `countText(count, "chat")` for count labels; it passes a numeric `count` to i18next. Interpolation values remain literal data, not nested translation keys or HTML; React escapes rendered text. Resolve translated labels when rendering or calling a presentation helper, not at module initialization.

## Workspace layout

Old **Defaults** links open **Providers & models**. Old access and chat settings links open **Chats**. Conversation deep links still open **Conversation logs**. Telegram lifecycle notices are separate from these pages.

Desktop navigation starts with visible page labels. **Collapse navigation** switches to an icon rail. **Expand navigation** restores the labels. The browser saves this preference when storage is available. On narrow screens, use **Sections**.

One sidebar account button shows the administrator role and ID when navigation is expanded. The compact rail and narrow header use its person icon. The same menu shows the account ID and **Sign out** at every width. Look for instructions and warnings next to the controls they apply to. **Refresh settings** refreshes configuration and related metadata. **Refresh records**, **Refresh chats**, and **Reload safe metadata** retain their separate read scopes. Page changes do not save settings. Editors remain mounted where needed to retain ordinary drafts; secret editors keep their existing navigation guards and clear sensitive state on expiry/sign-out.

Body and input text use 16 px at the default browser size. Navigation and primary list text use 15–16 px; help and secondary metadata use 14 px. Relative text sizes support browser font enlargement. Primary controls retain at least 44 px targets. Forms use a bounded reading width; data lists use the content width. Sections put their title and necessary context before controls rather than reserving a wide explanation column. Keyboard focus remains visible above the fixed changes bar.

- **Chats** shows a single [access table](#manage-chat-access) with names and full IDs, types, saved and draft access, and actions. An approved chat can still be paused. Access status does not verify model readiness.
- **Conversation logs** uses a desktop chat directory beside the reader. **Expand reading** temporarily hides the directory without changing saved records. Narrow screens use **Find or switch chat**. The unselected state explains the next action. **Read-only**, History, Branch view, and Event details retain the existing bounded reads, deep links, role distinctions, collapsed tool payloads, and loaded-page-only search. Selecting a chat does not load its runtime session.
- **Providers & models** manages provider connections, one **Allowed models** list, the **Bot model**, and its **Thinking level**. An allowed model is not selected automatically.
- **Tool permissions** manages the shared tool and MCP server lists. Each MCP tool requires both its own permission and the server's permission.
- **Skills** has one switch per skill. **Full description** appears only when the summary omits text. **Installation instructions** explains trusted-host file maintenance; the WebUI does not install or delete files. The dialog closes on section changes without focusing a hidden trigger.
- **MCP servers** uses compact rows and separate connection details. **Test & discover** is one explicit operation. Each row separates connection settings, saved server permission, the latest test result and published tool count. A pending server permission appears alongside the saved value. Editing remains a masked patch; closing retains the draft.
- **Secrets & variables** puts tabs, search, Add, and saved rows before optional GitHub connection details. Create, replace, keep unchanged, and delete are separate actions. GitHub mentions opens the same on-demand connection panel and shared credential store.
- **GitHub mentions** shows the saved author policy and local blockers before the editor. Use the actions beside blockers to edit authors, manage credentials, choose a bot model or check application status. Expand **Status details** for credential state, prior account verification, and application revisions. If GitHub metadata shows a newer revision, the blocker links to that revision. Review drafts, then select **Refresh settings** to load the latest settings before retrying application. Draft author changes do not repair saved state. Worker and delivery health are not measured by the connection metadata endpoint.
- **Telegram** selects [Polling or Webhook](#telegram-update-delivery) for all Telegram chats. It shows the saved mode, active receiver and any pending selection. **Reload status** keeps an unapplied selection unless it now matches the saved mode.
- **Schedule** adds tasks with a literal user message, allowed destination chat, future time, and optional fixed repeat interval. Task cards support revision-checked pause/resume and confirmed deletion; scheduled replies use the existing Pi Durable registry/outbox. The preview shows the destination and the first three runs for a repeating task, with local times and UTC offsets. See [scheduling semantics and recovery limits](schedules.md).
- **Audit log** retains exact server filters and grouped records. Actor, time, target, result, and revision are available; historical field diffs were not recorded. It is separate from conversation/tool content.

### Reading saved conversation content

The default History presentation shows full content returned by the existing bounded history endpoint, with ordinary messages separated from collapsed system/tool/context event groups. Truncation warnings still reflect the server response; this is not an unlimited transcript. Search, role filters, ordering, and pagination retain their loaded-page scope. Passive-context and compaction records are not promoted to addressed-user dialogue. Text claiming a sender role is displayed literally, never interpreted as authenticated identity.

The current tab remembers the presentation preference when session storage is available. In the default reading view, an entry’s inspection link opens the detail dialog without prefetching every entry. Branch view and record deep links remain available. Reading width and view preferences are presentation-only, not policy edits or backend writes.

The cache stamp reports the persisted read time, not live execution health. The warm-white/green frame, rounded surfaces, and bounded editor widths apply to every administration page; authentication, authorization, save confirmations, and sensitive-editor clearing retain their existing boundaries.

## Visual feedback

The global lower-left feedback button collects annotated or cropped screenshots and text. **Issues** lists private administrator feedback. The list shows each feedback title and ID, source page, status, update time, and whether a screenshot is attached. On wide screens these fields line up in columns. On narrow screens they stack under each title, with labels. The feedback form, issue actions, confirmations, analysis controls and update times follow the interface language. Titles and source text stay as reported; a URL in a title is not a link. The list does not load screenshots or analysis.

Choose **All**, **Open**, or **Closed** to filter by status. Changing the filter returns to the first page. Use **Previous page** or **Next page** to browse. **On this page** counts only the displayed feedback. The list does not show totals. **Refresh list** retries or reloads the current page without changing the filter.

Select a title to open the issue and see its status, actions, and original report. Returning to the list keeps the filter and page. Keyboard focus returns to the title you opened, or to the active filter if the issue is no longer on the page. The report comes before **Agent analysis** on narrow layouts and sits beside it where there is room. Close, reopen, and confirmed deletion are unchanged.

**Agent analysis** shows the latest attempt first, including any reason it stopped. Open **Run details** for the session, conversation, and model metadata, or **Previous analyses** to review older attempts. Real Durable sessions support explicitly requested agent analysis, structured proposals, inert SVG previews, and recorded choices. Choosing an option does not authorize implementation; code changes and automatic PRs remain disabled. See [collection privacy and rollout](visual-issues.md) and [analysis permissions and recovery](issue-analysis.md).

## Model setup save boundaries

1. Open **Providers & models**. Add or select a provider. Save and apply custom endpoint settings before authentication. Use the provider's API-key or OAuth action where supported. This saves credentials separately; it does not authorize a model or verify remote access.
2. In provider details, choose a model and select **Add to allowed models**. This stages the exact `provider/modelId` reference. It does not save or select the bot model.
3. Use **Edit bot model** or **Back to providers**. In **Bot model setup**, select **Bot model** from the allowed list and choose a compatible **Thinking level** (initially `off`).
4. Select **Review and save changes**, check **all** staged policy edits, then confirm **Save changes**. Wait for **Settings saved and applied**. Review the permissions on **Tool permissions** and **Skills** before granting access.

MCP connections, credentials, and runtime values have separate save actions. Saving settings attempts application immediately and can cancel active work. **Retry application** does not repeat the write. Discard cannot undo a committed write, completed authorization, or external action.

See [External acceptance handoff](#external-acceptance-handoff) for live provider and deployment checks.

## Enable passkey login

1. Set the bootstrap values in the root `.env`:

   ```dotenv
   BOT_ADMIN_ID=123456789
   ADMIN_HOST=127.0.0.1
   ADMIN_PORT=17465
   ```

   - Use the real administrator's numeric Bot API user ID.
   - Keep `BOT_TOKEN` and other required bot credentials configured as before.
   - `BOT_ADMIN_ID` is required. It configures the always-on WebUI but does not grant bot chat access. Without `SUMIRE_ORIGIN`, the browser URL is `http://localhost:17465`. Outside the supplied Compose configuration, a custom `ADMIN_PORT` changes this URL too. The supplied `compose.yaml` fixes the backend and published port at `17465`; an `ADMIN_PORT` value in `.env` does not override it.
   - Local passkeys require a browser that supports WebAuthn and Secure cookies on `localhost`. Open the URL on the computer that runs Sumire. Do not replace `localhost` with a LAN address or open it inside Telegram.
   - For remote access, set `SUMIRE_ORIGIN=https://sumire.example.com`. Use an HTTPS origin with a DNS hostname, not an IP address. Do not include credentials, a trailing slash, path, query, or fragment.
   - **Upgrading:** Rename `ADMIN_ORIGIN` to `SUMIRE_ORIGIN` in the root `.env` or GitHub Actions repository variables before deploying. Keep the same URL to preserve passkeys and scene links. Sumire ignores both the old name and `THREE_PROJECTS_BASE_DOMAIN`. Without the new value the WebUI uses localhost and the 3D scene and project tools are unavailable.
   - Missing or blank `BOT_ADMIN_ID` stops startup, even when model credentials already exist. `ADMIN_PORT` must be an integer from 1 to 65535.
   - An unset, empty, or whitespace-only `ADMIN_HOST` uses `127.0.0.1`. Set `0.0.0.0` only inside a private container network. Keep the published host port private.
   - Telegram Web Login, BotFather domain registration, and `TELEGRAM_LOGIN_CLIENT_ID` / `TELEGRAM_LOGIN_CLIENT_SECRET` are not required. Remove unused login credentials from the deployment.
2. For remote HTTPS access only, route the configured origin to the private backend. Retain the original Host header. Do not publish the application port on a public interface. Local access needs no reverse proxy.
3. Rebuild and restart with `docker compose up -d --build sumire`.
4. Select **Set up a passkey** on the sign-in page for instructions. Send `/admin` in a private chat with Sumire. Only `BOT_ADMIN_ID` receives the setup link. For first registration, type the command yourself. This works even if commands are paused or `/admin` is off, before chat approval and while policies are pending or failed. It does not start a model turn or grant bot access.
5. For local access, copy the private setup URL into a browser on the computer that runs Sumire. For HTTPS access, open **Register passkey** in your system browser. Complete the device fingerprint, face, or PIN check.
   - The setup link expires after five minutes. Only the newest link works. If registration is denied, follow the recovery instructions to request a fresh link with `/admin`, or return to sign-in if you already registered. Do not forward the link or share it. Telegram bot chats are not end-to-end encrypted.
   - The token is in the URL fragment, not an HTTP query. The page removes the fragment before registration requests. The server stores only its hash.
   - Registration requires the private setup token and a one-use browser-bound challenge. Public visitors cannot claim an unconfigured account.
6. Later visits use **Sign in with passkey**. Open `http://localhost:17465`, the configured `SUMIRE_ORIGIN`, or use `/admin` again if [enabled](#slash-commands). Once a passkey exists, `/admin` follows the saved command settings and sends only the ordinary WebUI link. It cannot add or replace a credential.

The server uses SimpleWebAuthn to check the challenge, exact origin, RP ID, user verification, signature, credential owner, and authenticator counter. Synced passkeys with zero counters are supported. Session cookies remain Secure and HttpOnly. Mutation requests require Origin and CSRF checks.

The initial credential can be synced through your device's passkey provider. Another device can also use the browser's supported cross-device passkey flow. The passkey belongs to the configured domain. A domain change can require recovery and new enrollment. This includes a move from `localhost` to a public domain. Local setup does not add a password fallback or let public visitors create an account.

Reference: <https://simplewebauthn.dev/docs/packages/server>.

## HTTPS deployment

Check ports before starting services:

```sh
listenr
```

The default backend port is **17465**. It was available when selected. The development frontend uses **17466** with strict port checking. Recheck both on the deployment host. Do not stop another service to free a port.

Use the root `compose.yaml`:

```sh
docker compose up -d --build
```

Compose binds `127.0.0.1:17465` on the host and listens on all container interfaces when the WebUI is enabled. To change that port in Compose, update its `environment`, `ports`, and healthcheck together; changing `.env` alone has no effect. The healthcheck fails when the required administrator ID is missing; otherwise it checks the WebUI with the configured Host header. It does not claim host port 443. Attach the host's existing HTTPS ingress. For example, an existing Caddy installation can use:

```caddyfile
sumire.example.com {
    reverse_proxy 127.0.0.1:17465 {
        header_up Host {http.request.host}
    }
}
```

For a reverse proxy in another container, use a private Docker network and the `sumire:17465` service address instead of host loopback. Do not publish the backend on `0.0.0.0` on the host. Configure TLS, ingress access logs, and the public domain outside Sumire. Ingress logs must not record request bodies. Passkey setup tokens are sent only in same-origin JSON bodies, not URL queries.

The backend does not trust `Forwarded` or `X-Forwarded-*` headers. It uses the exact configured origin, or the default localhost origin, and checks the Host header. It sends HSTS only for an HTTPS origin. Rate limits use the socket peer, so a proxy shares the login budget across users. This is suitable for the single-administrator service. Configure matching body and request limits at the ingress. `/healthz` is a liveness check, not proof of valid providers or applied settings.

Cookies are host-only, Secure, HttpOnly, and SameSite=Strict. Administrator sessions expire after seven idle days or 30 days total. Authenticated API requests reset the idle timeout but do not extend the total lifetime. Mutations require the session's CSRF token and the exact Origin. Logout revokes the server-side session and cancels provider login interactions owned by it.

## Telegram update delivery

**Polling** is the default for new and upgraded installations. Sumire requests updates from Telegram. It needs no public endpoint. Setting `SUMIRE_ORIGIN` alone does not enable Webhook.

1. For **Webhook**, configure [HTTPS ingress](#https-deployment) with a publicly reachable `SUMIRE_ORIGIN` on port 443, 80, 88 or 8443. All four ports require HTTPS. Changing the origin requires recreating the service. Check passkey access for the new hostname before switching.
2. Forward `POST /telegram/webhook` to the same private backend. Preserve the original `Host`, JSON body (up to 1 MiB), and `X-Telegram-Bot-Api-Secret-Token` header. Do not log the header or request body. Allow Telegram through any proxy login challenge **only on this route**. Sumire generates a new secret on each registration. Never put a bot token in the URL.
3. Open **Telegram**, select **Webhook** or **Polling**, then choose **Apply mode**. This changes the receiver immediately and saves the mode for this bot in `.telegramagent/admin.sqlite`. It does not save policy drafts or restart the bot. Only one receiver may use a bot token. Starting Polling removes the token's webhook; neither mode drops pending Telegram updates.
4. Check **Active** and send `/id` (if enabled) or a normal message in an allowed chat. Registration success does not prove that Telegram can reach the proxy. On failure, choose **Reload status**. Sumire tries to restore the last saved mode after a failed switch. If **Active** says **Not running**, fix the configuration and apply the mode again, or select **Polling**. Switch back to Polling before removing HTTPS or rolling back to a polling-only release.

The administrator API uses `GET /api/telegram/transport` and `PUT /api/telegram/transport`. A write requires the signed-in session, Origin and CSRF checks and a JSON body such as `{"mode":"webhook","expectedMode":"polling"}`. Stale or concurrent writes return 409. The API does not accept a custom webhook URL or return the secret.

## Slash commands

Open **Slash commands** next to **Telegram**. The settings apply to all chats. New installations and policies without command settings start with all ten commands selected and the pause off. Selection does not grant chat access or tool permissions.

1. Use the switches in **Common tasks**, **Basic information**, **Conversation management**, and **Access and administration**. The selection count is separate from availability. The status counts use the same rules as the command rows, including administrator and backend restrictions. Pausing all commands marks them all paused without changing the selection. The `/bash` preview checks `vmBackend` and the built-in `bash` tool from `GET /api/inventory` against the draft permissions. You can clear every selection.
2. To stop commands temporarily, turn on **Pause all commands**. This locks the individual switches without changing them. Turn the pause off to restore the previous selection, subject to current permissions.
3. Select **Review and save changes**. Check the effects of disabling commands and any drafts on other pages. Confirm **Save changes**. Applying the policy cancels active work. Wait for **Settings saved and applied**. To abandon an unsaved draft, use **Discard settings changes**.

| Command | Additional rules |
| --- | --- |
| `/bash` | Runs commands on the bot host without Pi. Requires native and `bash` in **Tool permissions**, not `just_bash`. Turning off the command leaves Pi’s `bash` grant intact. |
| `/f`, `/t` | Article source and publication restrictions and market-data delivery rules still apply. The `/f` switch also covers media captions. |
| `/start`, `/help`, `/id` | Welcome and help messages omit disabled commands and their examples. |
| `/cancel`, `/reset` | Disabling text commands does not remove **Abort streaming**. Only the initiator or administrator can use it in an allowed chat. |
| `/allow`, `/admin` | Use the saved switches even before chat approval or while application is pending or failed. Disabling them stops new access requests and Telegram sign-in links, not existing links or browser sign-in. Only [first passkey setup](#enable-passkey-login) bypasses the switches. |

Other commands require an approved, unpaused chat and the current applied policy. The bot ignores a disabled command even if typed manually or selected from a cached menu. It does not send the command to Pi. Pausing commands does not disable ordinary conversation, schedules or callback buttons.

The bot refreshes the default and administrator-private menus at startup and after successful application. Telegram can cache old menus. A failure in one menu does not undo the policy or stop the other update. Verify enforcement first. Retry a failed application with **Retry application**. For a menu-only failure, the next successful application or restart retries both menus.

**Rollback:** Before upgrading, [back up the stopped service](#backup-and-recovery) and record its version. Older versions can reject the new policy field and cannot enforce these restrictions. Do not open an updated database with an older image. Test a matching version and backup in isolation and reconcile later grants, passkeys and shell permission changes. If restrictions cannot be preserved, keep Telegram intake stopped and fix the newer version.

## First-start import

The database is `.telegramagent/admin.sqlite`, separate from Pi's session databases.

- New databases start with empty private-user and group/channel access lists. Neither the administrator ID nor obsolete environment access values seed chat grants.
- An approved private user never authorizes an otherwise unapproved group. Observing a chat ID or name creates directory metadata, not approval.
- Valid entries are copied once into protected administration state from the [MCP import file](../apps/bot/README.md#mcp-servers). Invalid entries are skipped. The import report records accepted and skipped counts without rejected names or values. The source remains unchanged. After import, restart does not read the source again. The read-only Docker mount remains an import source, not the active editable configuration after import.
- If no provider configuration or previous model/provider import exists, startup can initialize provider metadata from locally configured Pi authentication. It never replaces saved providers or copies credentials into the policy. Sumire still observes chat directories but does **not** import model or thinking selections from sessions.
- The initial model is unset. Follow [model setup](#model-setup-save-boundaries) before requesting model work. The bot does not choose a model from available credentials.
- Ordinary built-in tools and loaded skills can be enabled on first registration. Inspect the shared lists, including shell and file access. [Opt-in tools](#tool-permissions) and MCP discovery have separate rules.
- **Audit log → Import reports** and authenticated `GET /api/imports` retain historical reports. An old session import report is not a current setting or an instruction to reimport.

## Request chat access with /allow

1. If [enabled](#slash-commands), send `/allow` without arguments in the private chat, group, or supergroup to approve. `/allow@your_bot` also works. Ordinary denied messages remain silent. Channel posts do not support this command; manage channel IDs in the WebUI.
2. Give the returned link to the administrator. With HTTPS, use **Review chat access**. With the default localhost origin, copy the URL into a browser on the computer that runs Sumire, not Telegram's embedded browser. A phone's `localhost` is not the Sumire host. Remote access requires an HTTPS `SUMIRE_ORIGIN` and a Passkey registered for that domain.
3. Sign in with the existing administrator Passkey. The page removes the token fragment before network requests and retains the pending request in browser-tab session storage through sign-in and reload. Storage-disabled browsers cannot retain it through reload. Success, invalidation, expiry, dismissal, or sign-out clears the intent.
4. Verify the chat type and complete numeric ID before selecting **Approve chat**. A name is an untrusted label. If the chat is paused, the confirmation warns that approving **resumes it with all shared permissions**. Dismiss the request if the chat must stay paused. Opening the URL and signing in do not grant access or enroll a Passkey.
5. Check application status and revision details. This confirmation saves the chat's access separately from policy drafts. It does not add tools, servers, skills, or models to the shared lists. Application can cancel active work. Pending or failed application blocks new work; correct any configuration failure before using **Retry application**.

The server generates a 32-byte random hex token and stores only its SHA-256 hash with the Telegram-supplied chat metadata and configured origin. Links expire after 15 minutes. A new request replaces the previous link for that chat after a one-minute cooldown. At most 1,000 unexpired requests exist. Restart retains pending requests until expiry. Changing origin invalidates them. The URL does not accept a caller-supplied target chat ID.

Resolution and approval require an administrator session, exact Origin, CSRF token, and same-origin JSON POST. Approval atomically consumes the request, changes only that chat's access, and records an audit event and policy revision. For a paused chat it removes the pause marker. Revision conflicts leave the request usable; reload and review before confirming again. A consumed link cannot restore later-revoked access. Do not log HTTP request bodies at ingress: resolution and approval bodies contain request tokens.

## Database-only access

Only the applied SQLite policy controls chat access. Environment allowlists do not grant access, even if storage is unavailable. Approval is recorded in `privateUsers` or `groups`. Each entry in `pausedChatIds` must be unique and approved. A chat is allowed only when approved and not paused. Historical access reviews under **Audit log → Import reports** cannot grant or restore access.

## Policy behavior

Each permission list applies to all allowed chats. Empty means no permission in that category. There is no per-chat model, inheritance, or override. If a capability is not suitable for every active chat, remove it from the shared permissions or pause the chats that must not use it. The automatic pause check runs during migration, **not** on later administrator edits.

New sessions, restored sessions, reply forks, and schedules use the current bot model and thinking level, never a selection from session history. The provider must be enabled and authenticated. The selected model must be allowed, available, and compatible with the thinking level. A missing model blocks model requests; choose one in **Providers & models**. There is no automatic fallback. GitHub mentions and issue analysis use these model settings but have independent authorization rules.

Sharing settings does not merge Pi Durable sessions, conversation history, working directories, tool state, or MCP connections. All users and topics in a chat share `/workspace`. [Live canvas files](#canvas-working-files) are separate and scoped to the original chat and topic. Private-only, scheduled-run, and article restrictions still apply. Direct and CodeMode calls enforce the same permissions, including the server gate for MCP tools. Discovery and exposure do not grant access.

Saving settings writes a revision and an audit record together. Runtime application cancels affected admitted work and closes cached sessions without deleting history. Current implementation rebuilds all cached chats for an administration change, not only the changed chat. An authorization epoch also cancels pre-change persisted work after restart, including MCP-only edits. New calls are denied while a revision is pending or failed. Completed external side effects cannot be reversed. Concurrent saves use one application worker. It applies the latest saved revision and does not install superseded provider settings. A failed application remains visible and can be retried.

| State | Enforcement |
| --- | --- |
| Unapproved or paused chat | Reject before commands, attachments, callbacks, or passive context, except the narrow `/admin` and `/allow` bootstrap handlers. |
| Pending or failed revision | Deny new model and tool calls; keep administrator repair endpoints available. |
| Previously discovered tool | Recheck current authorization at execution, including calls through codemode. |
| Active work during application | Cancel queued and active work, close cached sessions, and retain transcript files. |
| Restart or branch restoration | Restore current model settings and enforce current permissions; do not replay withdrawn unsafe work. |
| External action already started | Cancellation cannot reverse an external effect. |

Telegram does not provide `/model`, `/provider`, `/login`, or `/thinking`. `/reset` removes conversation state, not the shared policy or access. Model requests, compaction, native tools, CodeMode calls, and MCP calls check current authorization.

## Presentation

The WebUI uses a light background even when the operating system prefers dark mode. A forest-green highlight marks the current section in the navigation. The floral header shows the page title and, where available, the **Refresh settings** button. Destructive controls have a visible boundary. Control groups retain fieldset semantics without a border notch. Selectors use the section-aware Radix control; date fields retain native date semantics within Radix text fields.

Each section has an error boundary. A malformed record shows a local error and a retry action, not a blank app. Navigation, the save bar, and other sections remain available. Retrying a display does not submit a mutation.

## Manage chat access

Open **Chats**. The **Chat access** table combines private users, groups, supergroups, and channels. It lists approved IDs, including paused chats, and pending changes. Each ID appears once in numeric order. The columns show name and full ID, type, access status, and actions. On narrow screens, the actions stack below the chat details so you can see them without scrolling sideways.

1. **Approve:** Enter the complete Telegram ID in **Telegram ID to approve** above the table. Use a positive ID for a private user or a negative ID for a group or channel. Verify the ID independently. **Review approval** stages that ID and opens the policy review. **Clear ID input** clears unfinished input.
2. **Pause or resume:** Pause keeps the approval but blocks use after application. Resume restores access to the current shared permissions. Check those permissions before resuming.
3. **Revoke:** Revoke access removes approval and any pause marker when saved. The row disappears after the save. It does not delete directory metadata or history.
4. **Undo:** Before saving, undo the row's changes to restore its saved state. The table distinguishes saved status from drafts. Cancelling review keeps the draft.
5. **Apply:** Use **Review and save changes → Save changes**. This writes every staged policy change, not just the visible rows. Check application status. The separately confirmed [`/allow` request](#request-chat-access-with-allow) does not use this draft.

**Search chats** filters by name or complete ID across the table before pagination (20 rows per page). Clearing search shows all access rows, not every observed Telegram chat. For names and types, Chats reads the directory in pages of 100 until the last page or 1,000 records. Approvals beyond the directory limit still appear. IDs stay usable when metadata is missing or loading fails. Retry a failed read, or search by ID when a name is unavailable.

Directory metadata lives in `.telegramagent/admin.sqlite` and is independent of Pi sessions. Telegram observations update names; blank, ID-only, inferred startup, and delayed approval data cannot erase known names. Missing names may return on later observations. Reading the directory does not contact Telegram, inspect messages, or start a session.

Open **Conversation logs** for saved conversations and **Audit log** for administrative changes. Policy saves use the target `settings`; they do not create a per-chat history of every changed field. The directory and audit records are not proof of current access.

## Durable Inspector

Open **Conversation logs** and use **Find or switch chat**. The shared selector searches names and complete numeric IDs across the bounded stored directory, with 100 matches per page. It is not a search of all Telegram chats. **Manage chat access** opens the access table at the corresponding row or the approval input. It does not grant access. Deep links retain `section=Durable`, `chat`, `view`, and optional conversation, task, scope, and object IDs. A chat change clears previous-chat inspector context and cursor state. Refresh and browser back/forward restore the linked selection. Moving between sections preserves policy drafts and the existing discard confirmation. Old query, metadata, and inspector responses cannot replace the current chat.

**History** is the default reading view. Without an explicit conversation ID, it uses only the persisted selected conversation; a missing selection never falls back to the first row or an active marker. Each page contains at most 25 saved entries. Native pagination starts with the latest entries; the reader reverses each page into creation order, not timestamp order. Use **Older records** and **Newer records** by the search results count or below the records to change pages. Groups start only at native `pi.user` entries; passive context and compaction do not create user turns. Leading entries are labeled **Earlier context on this page** because their preceding turn can be outside the page. Inherited entries retain their origin conversation ID and are labeled accordingly.

**Search loaded page** and **Record type** filter only the bounded page, including its captured thinking and tool content. Counts identify matching and loaded records, not complete history. User and assistant text appear inline; thinking, tool arguments, and tool output start collapsed. Selecting **Inspect entry** opens **Event details**. Escape closes the dialog and returns focus to its opening link when available. Selection keeps the history page and filters. Detail reads use the inspected conversation's ancestry, even for an inherited entry. A selected record outside the page or filters is labeled rather than inserted into the list.

History is saved model-facing entry content, not a complete Telegram archive or a captured provider request. It does not apply head ranges or context edits to reconstruct model input, expose arbitrary internal payloads, or recover uncaptured information. Empty, omitted, truncated, unavailable, and failed content have separate labels. Read times identify independent history and detail reads.

Read the context first: the chat name, inspected conversation, whether it matches the persisted selected conversation, and available parent/fork and owner relationships. This context stays visible in Tasks, Documents, and Entries. The inspected conversation is separate from the server's persisted selection; inspecting a historical branch never changes that selection. Related-record links name their destination. Opening Tasks, Documents, or Entries keeps the inspected conversation as its target, including a conversation selected on a later page. Missing persisted-selection metadata is reported as unavailable, not inferred from the first conversation row.

**History and context** contains persisted session context and one bounded page of task history for the persisted selected conversation. It is collapsed below the primary workspace and remains separate from the records of the inspected conversation. Task status/outcome describes stored observations, not current execution, scheduler health, or response delivery. Counts refer only to the loaded page. Missing metadata, an empty page, a withheld value, an unavailable record, and a failed read have separate explanations. The read-only history warning and each block's read time appear beside the relevant data; the page is not an atomic snapshot.

**Branch view** connects loaded conversations, child tasks, entries, and document collections in a relationship navigator beside the selected record. Use **History** to read the inspected conversation without changing the bot's persisted selection. Expand controls and record links are separate: expanding reads the relevant bounded collection; selecting inspects the record without changing persisted selection. Expand a conversation to read one task page and one entry page. Expand document collections separately. Missing parents and cycles stay visible at the root; branches outside loaded pages are not inferred. Each collection has its own loading, error, incomplete, and pagination controls. Counts identify loaded conversations, not a complete record count.

On narrow screens, **Browse records** starts closed. Selecting a record closes navigation and moves keyboard focus to the loaded detail heading. Reopening navigation preserves expanded branches. Native modifier-click behavior and deep links remain available. Visual indentation is capped for deep branches without changing their semantic nesting or hiding records. On desktop, navigator height does not stretch the selected record.

The selected record shows its title, identity, available date, and content or approved document fields first. Role colors and icons identify record types; a separate marker identifies the inspected record. Colors do not imply live execution. Ordinary messages use the body font with preserved whitespace; tool output and arguments use monospace. Thinking remains collapsed. Content is literal text, not executable HTML.

**Record details** contains the full relationship and metadata fields. **Raw data** contains copyable metadata, entry-content, or approved-value JSON. Both start collapsed. Copy actions retain their manual-copy fallback. **Raw collections** contains the object tabs, metadata lists, scope selectors, and page controls; it does not repeat the selected list below normal content. Labels use structured metadata only and do not invent conversation titles, task descriptions, or message previews.

**Advanced inspection** provides direct Conversation ID lookup in Conversations and conversation/task scope IDs in other views. A Conversation ID lookup in Conversations retrieves that record with `objectId` and sets the inspection target, not the persisted selection. Related links, tab changes, and object deep links keep that target. Refresh resets pagination and local row selection; an explicit object deep link remains on that object. Browser back/forward between History entries retains the loaded page and filters. A different conversation or raw-object context starts at the first page. **Data scope and limits** contains the full limitations.

The Inspector is read-only and works only with an already loaded chat session, whether running or idle. **Not loaded** means no session is available for inspection. Viewing or refreshing does not open a database, authenticate a provider, start MCP, restore a branch, resume work, call tools/models, or deliver Telegram responses. It does not grant chat access. There are no execution or mutation controls.

| View | Displayed data |
| --- | --- |
| History | Bounded saved model-facing content in user-turn groups, loaded-page filters, ancestry-limited older/newer pages, and explicit Event details. Not a reconstructed request or Telegram archive. |
| Conversations | Inspected and persisted-selection context, parent/fork point, and named owner/task links. Selection is not running work. |
| Tasks | **Model response** for `pi.generation`, **Tool call** for `pi.tool`, **Compaction** for `pi.compaction`, and **Task** for all other kinds. Show the recorded outcome when present, or the stored status with an explicit absent-outcome explanation, owner links, and available start/end dates. An absent outcome means no outcome is recorded, not success. Nonterminal status is a stored observation, not a live execution claim. |
| Documents | Readable kind/scope labels and, after explicit document inspection, approved values as labeled fields. Technical details retain family membership and commit sequences. Created/retired sequence numbers identify commits, not dates. |
| Entries | Entry kind, role, tool name and result status when recorded, available date, and named task/head links. Explicit entry inspection adds bounded message text, thinking, tool arguments, and tool results. Images show MIME metadata only. |

Task `startedAt` and `endedAt` and entry `timestamp` use Unix milliseconds. Available dates and block read times use readable ISO UTC formatting. Missing dates remain unavailable; they are not replaced with the current time. Document `createdAt` and `retiredAt` are commit sequence numbers and are never formatted as dates. Unknown task kinds retain their internal kind in technical details without an inferred meaning.

Only version 1 of these singleton document projections has value access. After an explicit document detail read, the approved projection appears as labeled values without requiring JSON:

- `pi.agent`: model provider, model ID, and thinking level. Instructions, working directory, credentials, and provider session identity remain hidden.
- `pi.usage`: aggregate numeric usage, with per-model values in expandable groups. Values include input, output, cache-read, cache-write, total tokens, and corresponding reported costs when present. Opening a model group does not make another request. Aggregate values include numeric tool contributions without tool names or payloads. Missing numeric fields show **Not recorded**, not zero; empty usage is not proof of zero usage.
- `sumire.session`: the active-conversation reference, with a named link to inspect that conversation. The session ID and trust key remain hidden. An absent reference does not select a fallback conversation.

Unknown kinds, family members, task-scoped values, codemode stores/journals, and outbox content are withheld. Metadata JSON does not include arbitrary object fields. A withheld value is different from an unavailable value: the latter can follow task completion, retirement, or a missing object in the selected scope. Current reads do not reconstruct retired task documents or provide an exhaustive journal archive. An uninspected document remains metadata-only; it is not labeled as withheld or unavailable. Document fields use only the approved projection. Document values still require explicit inspection. Entry content is separate from document values and metadata JSON. Tool results and user messages can contain sensitive data; restrict administrator access and clipboard use. Content is shown as text, not executable HTML.

Refresh is manual; there is no polling or subscription. Outside tree expansion, each context change or refresh reads at most three inspector pages in order:

1. One conversation page with a selected-conversation projection.
2. One task-history page if the selection is known.
3. The requested inspection page if it has not been read.

UI pages contain at most 25 records. Selecting a History entry reads that entry's details without reloading its page. Expanding the tree makes additional bounded reads only for the expanded collections. The Inspector never scans all pages or all documents for a summary. A failed read leaves successful blocks available.

**Previous objects** and **Next objects** use continuation tokens bound to the chat and query. Tokens expire when the loaded owner is replaced. Refresh after a reset, policy application, or session close. Refresh returns to the first page. Context and raw-record panels show their read times. Separate reads do not form an atomic snapshot: records can change or retire between pages. Refresh to read the new state.

### Inspection API and limits

Authenticated `GET /api/chats/:chatId/durable` accepts `view=conversations|tasks|documents|entries|history`, `limit`, `cursor`, and optional `objectId`. Tasks, entries, and history require `conversationId`. Documents require `scope=session|conversation|task` (default conversation); conversation scope requires `conversationId`, task scope also requires `taskId`, and session scope excludes those IDs. Document values require an explicit `objectId` detail read. The `entries` list remains metadata-only; `history` adds bounded content to each returned entry. Entry/history `objectId` reads share the same ancestry gate and content projection. History scans exactly one native page in newest-first creation order, including ancestors only through their inclusive fork points. It retains each entry's original conversation ID and does not apply context edits or head-range reconstruction. IDs are resolved only in the selected chat and verified against the selected scope/entry ancestry. No route accepts a database path, SQL, arbitrary document address, or write operation.

- Loaded conversation responses add optional `selectedConversation` metadata, independently of the page: an object for an available persisted selection, or `null` if no selected conversation is available. Older responses without the field show selection unavailable rather than inferring a first-row selection. At most one targeted conversation read supplements the page; no transcript or arbitrary document fields are added.
- See the [Inspector](../apps/bot/src/admin/durable-inspector.ts) and [entry projector](../apps/bot/src/admin/durable-entry-content.ts) for current limits. The response remains valid JSON, but a truncated tool argument is only a text prefix. Do not parse it as a complete JSON object. Entry data, tool details, protocol signatures, and image bytes are excluded.
- Entry/history cursors retain a maximum entry ID so newer appends do not shift overflow replay offsets. Refresh includes newly appended entries. Tokens remain bound to the chat, view, scope, limit, and loaded owner; they do not establish an atomic snapshot.
- One inspection read per chat is admitted at a time. Session creation, reset, recovery eviction, policy invalidation, and shutdown coordinate with the same storage owner. A changing/busy owner returns a read error; refresh after the change finishes.
- Requests expire after five seconds or the remaining administrator-session lifetime, whichever is shorter. Disconnect/shutdown also cancels the request. Authentication is checked again before delivery; expired/revoked sessions receive no object data and the frontend clears its Inspector state.
- **Native allocation limit:** public Pi Storage scans materialize complete task/entry records, and an approved `document()` read materializes its complete value before projection. Response limits do not bound that native allocation. Cancellation cannot interrupt synchronous SQLite/JSON work. The read lease remains held until the underlying read actually settles; a deadline does not release it early or allow storage to close underneath it.
- API errors are sanitized. Invalid filters/cursors return 400, missing/unavailable document details 404, owner conflicts 409, deadline cancellation 408, oversized metadata 413, and failed reads 503. Session expiry returns 401. No raw payload, SQL, or database path is included in an error.

The Inspector adds no durable schema migration. For a display-only rollback between schema-compatible builds, roll back bot, admin, and contracts together after inspection reads drain. Do not abort agent work or restore an older database snapshot for a display-only change. A downgrade across [admin schema v6](#failed-upgrade-or-rollback) requires a matching pre-upgrade backup. See [External acceptance handoff](#external-acceptance-handoff) for deployment checks.

## Save status and scope

The bar shows **Settings saved and applied** only when there are no drafts, unfinished inputs, or active operations, and the saved and applied revisions match after successful application. It omits draft notices and save help. Clean, fully applied Conversation records views also hide unrelated save and revision controls. The status describes persistence and application only. **Providers & models** reports model setup separately: missing credentials require authentication, missing inventory means unknown status, and local configuration does not prove model execution.

Policy, provider and MCP drafts and unfinished policy inputs use the changes bar. A secret or variable draft alone shows its warning and actions in the editor instead. Pending or failed application still shows status and retry controls. One badge shows the highest-priority state: current operation, failed or pending application, pending policy count, then applied state. Revision numbers are under **Revision details**. The bar has a bounded scroll area at narrow widths. Status updates do not take focus; an explicit repair action can focus the bar.

Each pending scope has a separate notice. Only pending scopes have editor links. For each unfinished input, the bar names the page and field. **Continue editing** opens the page and disclosure, then focuses the input. A clear action removes only that input; endpoint discard restores the initial form.

**Review and save changes** lists staged policy edits across sections, including chat access, slash commands, the allowed-model list, bot model, thinking level, shared permissions, GitHub mention authors, and provider configuration. The review excludes credentials and endpoint values. Check that every active chat may use the proposed permissions and model. Revocation cannot undo completed external actions.

**Save changes** confirms the transaction. Cancel keeps staged changes. Unfinished input blocks confirmation and offers a link back to the editor.

| Scope | Save action | Other drafts |
| --- | --- | --- |
| Policy, including allowed models | Review and save changes, then confirm Save changes | Does not save MCP connections, credentials, or runtime values |
| MCP | Save connection | Does not save policy or provider drafts |
| Provider credentials | Save API key or explicit OAuth completion | Does not save model selection |

Disabled controls have nearby reasons where setup or pending edits block the action. During a save, configuration controls are unavailable. Conflicts retain browser drafts. Session expiry clears sensitive drafts and requires sign-in. A failed application can follow a successful persistence operation: inspect saved/applied revisions before retrying. Reload is blocked by policy edits, unstaged input, or an unresolved policy-save outcome, but retains staged MCP changes. Discarding policy changes does not discard MCP drafts.

### Recover a failed policy save

1. Select **Load latest and review draft**. This reads saved settings without discarding local edits or waiting for inventory and audit reads. It verifies the policy, revision numbers, and application status before opening the review. It does not write settings. Another policy submission is blocked until the failed attempt has been read and reviewed.
2. Inspect **Review recovered settings draft**. Unedited fields keep their latest saved values. Non-overlapping local edits are retained; matching values show **Already saved**.
3. Resolve each overlapping change with **Keep saved value** or **Use draft value**. Expand **Compare values** to inspect saved and draft values. Each permission list and the ordered provider list are compared as whole values. The selected slash commands form one list; the pause is a separate choice. Private approvals and their pauses are recovered together; group/channel approvals and their pauses form a separate unit. Choosing the draft replaces the corresponding unit. Lists are never combined automatically. Check the model and thinking level separately.
4. Select **Use recovered draft**. This adopts the latest revision as the save base and opens the existing settings review if changes remain. Finish any unrelated unfinished inputs before confirmation. Cancellation or a failed settings read retains the original draft and save base.
5. Review and confirm **Save changes**. Validation checks policy structure and references before submission; backend checks remain authoritative. Another concurrent save can require another recovery review. No automatic retry occurs.

A failed response can follow a committed write. Recovery retains the submitted policy and later local edits, including edits that restore an original value. **Discard settings changes** discards local edits only; it cannot undo an unconfirmed write. The unresolved-outcome warning and recovery action remain until saved settings are read and reviewed. A 409 response without a changed revision keeps its save error rather than claiming a revision conflict.

A successful settings response records its saved revision and application status before related data is refreshed. If inventory, audit, or import refresh fails, the error identifies a refresh failure. Use **Reload** instead of repeating the save. Failed or pending application remains visible and requires its existing application workflow. Retained recovery state stays in memory and clears on sign-out or session expiry. Responses from an earlier session cannot replace a later session's drafts.

After resolving conflicts, recheck [access](#manage-chat-access) and [model settings](#model-providers) against the latest saved permissions before confirming. An ID must still be approved to be paused; the selected model must still be allowed.

## 3D scenes

Sign in and open **3D scenes**. Search by title or part of a scene ID, or filter by **Published** or **Unpublished**. The list shows the most recently updated scenes first. **Refresh scenes** reloads this list only. Open or copy a published scene's permanent URL from its row.

With all three [live canvas tools](../apps/bot/README.md#share-a-3d-scene) enabled, requests for new 3D works in authorized Telegram chats default to a **public Live Canvas** without a separate confirmation. This includes private chats. Requests not to publish, private previews and code samples do not use the live tools. Anyone with the link can watch without signing in. The link grants no editing, retry, publication or withdrawal rights.

The initial canvas shows a light gray grid and **正在創作中…** without starting WebGL. This means there is no visible work yet, not that a task is running. The first verified project replaces the grid automatically. Even simple shapes use a Three.js project. There is no alternate JSON creation path.

A live viewer checks for project revisions about every two seconds while visible. It can skip intermediate versions. A new revision reloads the project, so the camera position may change. A connection failure keeps the last drawing but removes the project frame until the viewer verifies the current release again. The viewer retries with a delay of up to 30 seconds. After confirmed withdrawal it clears the scene and stops checking. Older static scenes still load once.

Published projects define their own controls. The following controls apply to older JSON drawings, which remain viewable but cannot be edited. Drag with the right mouse button or two fingers to pan without rotating. To pan with the keyboard, focus the 3D view and press **Shift** + an arrow key. Left-button drag, one-finger drag, and unmodified arrow keys still orbit the scene.

Click the middle mouse button on the scene to reset the view. Scrolling the mouse wheel still zooms. Use the camera toolbar for **Zoom in**, **Zoom out**, and **Reset view**. Select **Scene information** (ⓘ) in the upper-right corner for the title and description. If the scene includes animation, use the same panel to play or pause it. Animation starts paused when the browser reports a reduced-motion preference.

Select **Unpublish** on a scene row to stop public access without deleting the scene. Select **Publish**, then confirm **Restore publication** to make the same URL public again. Both actions require confirmation and take effect immediately, without saving policy drafts. A scene edit does not restore its visibility. Old copies that visitors saved are not recalled. Publication changes from this page appear in **Audit log**.

Proxy the whole `/three/` path to Sumire, including `/three/<id>/data`, `/three/<id>/live`, `/three/<id>/download` and `/three/<id>/project/<revision>/`. Preserve `Host`, `Content-Disposition`, `X-Sumire-Live`, `X-Sumire-Revision`, `X-Sumire-Project-Revision`, the Content Security Policy and the project files' CORS headers. Do not cache responses, including errors. Do not record scene bodies or share paths in ingress logs. There is no public directory.

## Three.js project publishing

**Every successful live build publishes the program and all bundled assets on the original canvas.** This includes intermediate versions (checkpoints). Live projects need no second URL, wildcard DNS, confirmation button or Telegram screenshots. Checkpoints trigger no additional Telegram notifications.

In Telegram, **開啟** opens the public link. **下載** downloads the current release’s HTML from `/three/<id>/download` (or `/download` on a standalone project host). The HTML loads assets from that public revision, so it needs a network connection and stops loading them after replacement or withdrawal. A blank canvas has no file to download.

The viewer loads the current release in an iframe with scripts enabled but no access to the parent page, cookies or storage. Only that revision supplies code and assets. Do not remove the sandbox, add `allow-same-origin` or set `X-Frame-Options: DENY` on the project entry.

The canvas switches releases even when the drawing has not changed. If there is a drawing, select **Show drawing** or **Show project** to switch views. Hiding the tab removes the frame until the next successful check. Already published projects linked to a public canvas open at the original URL after upgrade. The upgrade does not publish pending previews.

### Enable project publishing

**Review existing grants before upgrading.** Group access changes even if you keep the same permissions:

- Live publishing lets any identified human in the original approved group and topic edit and publish on existing public canvases without taking ownership.
- With live publishing enabled, coding tools can access working files, including unpublished changes, even if project reads are off.
- `threejs_read_project` lets these members inspect the current live revision’s saved source, including previously creator-only snapshots.

Pause affected chats or revoke unsuitable grants before rollout. [Stop writes and back up project state](#project-recovery). Rebuild the bot image to include the bundled skill.

1. Set `SUMIRE_ORIGIN` to the WebUI's HTTPS origin in the root `.env` or a GitHub Actions repository **variable**. Route that hostname and all canvas paths to `127.0.0.1:17465`. Keep the backend private. Verify the [offline worker](../packages/three-projects/resources/README.md#offline-smoke-test) and canvas route in staging.
2. Start matching images. Standalone native runs do not connect to the Docker worker.
   - Local QEMU (default): `docker compose up -d --build --wait`.
   - Local native: set `BOT_VM_BACKEND=native`, then run `docker compose --profile three-native up -d --build --wait`.
   - GitHub Actions defaults to native and selects profiles automatically. If you also serve standalone projects, recreate the display service with the matching image. Older display images do not recognize canvas-only releases.
3. In **Tool permissions → Three.js scenes**, grant `threejs_open_canvas`, `threejs_build_project` and `threejs_unpublish_scene` only if every approved user may publish immediately. This includes files in `public/` even if the project never requests them. Article runs, schedules and CodeMode cannot invoke these tools.
4. In [**Skills**](#skills), select `create-threejs-project` for on-demand creation and editing guidance. To let Pi load instructions without shell access, grant `read` on either backend. Do not enable a shell just to read a skill: it also permits workspace writes. Grant native access only to [trusted chats](#trust-boundary). Use **Review and save changes** and confirm **Save changes**. The skill neither grants nor revokes publication rights.

**Optional project reads:** Enable `threejs_read_project` separately in **Tool permissions → Three.js scenes**. It is off by default. Identified members of the original approved group and topic, or the creator in a private chat, can inspect the current live revision by replying to the original public canvas message or a confirmed linked reply. This tool works without publication grants and does not grant workspace access. Editing does not require it.

When enabled, new live builds save the original `index.html`, code under `src/` and the project path in the private project database. Snapshots include unused code but not assets. Code must be UTF-8 text without NUL bytes and total at most 1 MiB. If no snapshot is available, including for older releases, the tool can still inspect the published files. It does not restore workspace files.

The bot keeps snapshots for the active release and the preceding final. Withdrawing a canvas stops new reads without deleting the data. Disabling this tool stops project reads and snapshot capture, not coding access to working files. Content already sent to the model can remain in chat history. Only enable the tool if the model may see this code.

**Upgrade:** At startup, the bot moves existing permissions to the `threejs_` names. Disabled tools stay disabled.

If you used the old JSON tools, the bot removes their create, read and update grants. It grants `threejs_open_canvas` on first discovery only if the previous policy allowed all four scene tools and project builds. Partial grants do not enable live publication. Check the group after upgrading, especially if you used the JSON tools alone. Keep withdrawal enabled for existing links. New works require the worker; existing drawings do not.

Standalone projects reject checkpoints and require creator confirmation after preview. Only the standalone site requires the `three-projects` Compose profile, wildcard DNS and TLS for `*.sumire.example.com` (if `SUMIRE_ORIGIN=https://sumire.example.com`). Route that wildcard to `127.0.0.1:17467`, preserving the original hostname without a port suffix, `Content-Disposition` and the assets’ CORS headers. Keep cookies host-only. Do not give the display service bot credentials. The standalone service does not serve new canvas-only releases.

### Project capacity

Sumire does not limit the number of Three.js projects or live canvases per creator or per installation. Monitor available disk space. [Unpublishing a canvas](#create-update-and-withdraw) does not delete its files.

Three.js does not define a maximum project size. The server limits input and output separately to **128 MiB each** by default, with up to **384 files per tree**. Set `THREE_PROJECT_MAX_MIB` to an integer from 24 to 512 in the root `.env` or in a non-secret GitHub Actions repository variable. Rebuild matching bot and worker images and recreate the services together using the commands above. Do not lower this value below the size of stored artifacts. The display service also validates them.

Budget for a full build and offline render checks on desktop and mobile for each checkpoint and the final version. This budget does not guarantee a successful render. Allow for the [worker memory and temporary storage](../packages/three-projects/resources/README.md#isolation), retained releases, decoded textures and viewer GPU memory. Verify on target devices. The preview time and screenshot limits still apply.

### Create, update, and withdraw

1. Ask Sumire for a 3D project in an approved chat. In a group, mention the bot and send as yourself. The bot sends one canvas link. Each live request permits up to two checkpoint attempts and one successful final. The bot counts a checkpoint before it calls the worker, even if the worker fails. A failed final can be retried. Failed builds leave the last published version or blank canvas in place.
2. Reply to the original public canvas message or a confirmed linked reply to edit, retry or request the preceding **final** version. Send as yourself in the original approved group and topic. In private chats and for standalone projects, only the creator can update the project. A URL or path grants no edit access.
3. Only the creator can withdraw the canvas in Telegram with **撤下畫布**. The administrator can withdraw or restore public access in [3D scenes](#3d-scenes). To withdraw a separate standalone site, use its publication notice.
4. `/cancel` and `/reset` do not retract a public version. They invalidate pending confirmations for standalone projects across the chat. After a reset, reply to the original canvas or a retained standalone notice.

### Canvas working files

Each live canvas has one private directory, `.telegramagent/threejs/<canvasId>`, in the existing `state` volume, outside chat sessions and public releases. It survives restarts, container recreation, backend switches and `/reset`. Editors share even unpublished changes. Edits to the same canvas run one at a time. The viewer serves only the active release, never this directory.

Grant the appropriate [coding tools](gondolin-sandbox.md#vm-backend) separately. With all three live grants, authorized direct and nested Pi calls using Native restricted tools or QEMU can use the selected `/threejs/<canvasId>/` alongside `/workspace`. Native host `bash` and Telegram `/bash` do not mount it. **Keep host `bash` off if you need canvas isolation.** Host commands can access all working directories as the bot user.

Pi should always pass the exact root `/threejs/<canvasId>` as the live build `path`. Use the root in the request prompt or the `workspacePath` returned by `threejs_open_canvas`. For compatibility, the host resolves validated legacy relative paths inside the selected canvas, never in the chat workspace. Standalone previews use a directory relative to `/workspace`, which is separate for each backend.

**Older live projects:** If the canvas root is empty, ask the creator to confirm the one-time copy of the original source and assets from the chat workspace. The creator can reply directly to this question in the same chat and topic, even if another member requested the edit. After explicit confirmation, verify the files and check that the root is still empty before copying them. Do not infer a match from a name, path or link, use a public bundle as source, or overwrite unpublished work from a snapshot. If the originals are missing or uncertain, stop.

Put `index.html`, `src/` and optional `public/` assets in the project root. Use external JavaScript and CSS files, relative URLs, WebGL 2, and the installed Three.js package. For example, put images, `.glb` or `.gltf` models and their buffers in `public/`. Load `./model.glb` with `GLTFLoader` from `three/addons/loaders/GLTFLoader.js`. Use `ShaderMaterial` for custom GLSL and `AnimationMixer` or a render loop for animation. Edit the source files that change and rebuild the project. Project-specific build configuration, remote assets, browser workers and extra npm packages are not supported. For complex scenes, use instancing for repeated objects and merge static geometry. The preview stops animation frames for the screenshot. This does not stop animation on the published page.

Native builds and previews run in separate processes in one offline container. QEMU uses separate offline VMs. Neither worker receives the bot's credentials. Sumire retains up to four standalone drafts per creator and 32 per installation. Standalone drafts expire after 24 hours and confirmation buttons after 30 minutes. Publish only trusted code and assets you have permission to distribute.

### Project recovery

**Project rollback** publishes the preceding final, not the last checkpoint. It does not revert working files. In the sequence final A → checkpoint B → checkpoint C → final D, rollback from either C or D restores A. A project with only checkpoints has no rollback target. Releases from before this upgrade count as finals.

**Before deployment**, follow [Backup and recovery](#backup-and-recovery). Drain edits, stop the bot and capture the full `state` volume (including `threejs/`, Durable sessions, `three-scenes.sqlite`, `three-projects.sqlite` and `three-project-drafts/`) and the `three-project-public` volume at the same point in time. On isolated copies, check that the new image can open the old data and restart repeatedly without changing visibility or duplicating a publication.

**On restart**, recovery can record a missing receipt only if the public revision already switched and is still current. It does not repeat an interrupted live build. Do not retry publication without a live request and a fresh permission check.

**Stop writes** if routing, authorization or storage checks fail. Stop new builds if publication is duplicated, the wrong canvas changes, old files remain public or the rollback target disappears. Remove `threejs_build_project` from **Tool permissions** and apply the change. Disabling the skill does not stop builds. Disabling builds does not withdraw content. Unpublish affected canvases in **3D scenes**; stopping the standalone display service does not affect them.

**For a deployment rollback**, stop writes and preserve new working files and receipts. Do not run an old image against incompatible data or overwrite newer work. Reconcile edits, publications and withdrawals since the backup before [restoring the matching images and backup](#failed-upgrade-or-rollback). Before reopening ingress, verify each URL, owner, visibility, active revision, rollback target and pending approval. Never restore withdrawn access.

## Audit filters and grouped records

Audit starts with recent records and a closed **Filters** disclosure. Operation and result choices use readable labels mapped to exact API values. **Other exact value** supports historical or unknown values. These choices do not describe the complete audit history. Actor and both date fields are inside Filters. Dates include the full day in the browser's time zone, matching the record timestamps even when daylight saving time changes. Their accessible names match the visible labels, including **Actor (exact)**, **Operation type**, **Result**, **From date (local time)**, and **Through date (local time)**. Custom exact-value inputs have separate names. Active filters remain visible when the disclosure is closed. Expanded fields use two rows on desktop and one column on narrow screens. They apply to all retained records on the server, not just the loaded page. The authenticated `GET /api/audit` endpoint accepts optional `actor`, `operation`, `outcome`, `from`, and `to` query parameters. Text filters contain 1–128 characters. Dates are non-negative integer Unix milliseconds; reversed bounds and duplicate filter parameters are rejected. The response remains an array, ordered by descending record ID, with 100 records per page and the existing bounded `offset` parameter. Unfiltered callers remain compatible. Live inserts can shift offset pages; reload to see the latest records.

Adjacent structured save/application records for the same revision and save target are grouped within the loaded page. Failed applications remain visible in the group summary; expand it for each record and raw data. Groups can continue on adjacent pages, and filters can omit related records. Login events and unrelated save targets stay separate. Historical field-level changes were not recorded; the UI does not invent a change diff. Filtering and pagination do not reload or clear policy drafts.

## Skills

**Skills** controls which loaded Pi skills appear in each chat’s model prompt. The inventory contains skill names and descriptions, not file paths or file content. Descriptions are untrusted text, not executable instructions in the WebUI. Maintenance instructions are in the **Installation instructions** dialog. An empty inventory has a direct action to open them.

- Use one switch per skill to enable or disable it for all allowed chats. An empty list selects no skills. Use **Review and save changes**; the normal audit, application, and session invalidation rules apply.
- First registration adds newly loaded names to the shared list, up to 512 names. It does not grant chat or tool access. A persistent first-seen registry prevents restart from restoring manual removals. Names beyond capacity are retried on the next startup after space is available.
- Pi discovers root `skills/` and the bundled `load-public-url` and [`create-threejs-project`](../packages/pi-threejs/README.md) skills at startup. Restart after editing host files. For bundled changes, rebuild and recreate the bot container. Names outside the policy’s 1–256-character limit are skipped with a startup diagnostic; other skills and administration startup remain available. The WebUI does not install, edit, or delete skill files.
- If a saved or draft selection references a skill that is no longer loaded, the name remains visible but the skill is not added to prompts. Disable it to remove the reference.
- Both [coding backends](gondolin-sandbox.md#vm-backend) mount only enabled, loaded skills under `/skills/<name>`, including `SKILL.md` and its reference files. The mounts are read-only. Native host `bash` is not restricted to these mounts. Native lists skills in the prompt only if `read` or `just_bash` is allowed. Enabling a skill does not grant tool access. Disabling it does not erase previous content from conversation history. Tool and MCP permissions remain separate. Install only trusted skills.

## Tool permissions

Use **Tool permissions** to edit one list of allowed tool names and one list of MCP server names. There is no chat selector. **Shared permissions** includes pending edits hidden by the current filter. The old `section=Tools+%2F+MCP` link still opens this page.

- **Sources.** Select one or more sources to limit the list, not to grant access. The counts include distinct tool names, not server gates. Collapse the directory for a wider list. A dot on the button means a source filter is still active. Select **All sources** or deselect the last source to show all sources. On narrow screens, close the picker or select **Show results**. The list returns to your previous position if you did not change the selection.
- **Tool status.** Search by tool name, source label, or MCP server name within the selected sources. Search and status must both match. **Clear tool filters** resets both but keeps the sources and all pending edits. Filter for selected tools, blocked permissions, missing inventory, or unavailable capabilities. **Server gate blocked** means the tool name is selected but the MCP server is not allowed. A missing capability is a local setup problem, not a policy denial.
- **Tool and server groups.** The inventory groups non-MCP tools by source: Built-in tools, Polymarket, Three.js scenes, and Unknown source. Missing sources are not inferred from name prefixes. Each MCP group shows its connection setting, server permission, and current tools. Servers with no discovered tools still have permission rows, as do saved servers that are not in the inventory. Connection state does not change permission. Each collapsible group shows its tool count.
- **Expansion.** **Expand all** and **Collapse all** apply to the current sources. Selecting sources opens their groups. Search and status filters reveal matches. These temporary views do not replace the expansion preferences for **All sources**. Expanding or collapsing groups does not change permissions or discard drafts. In **All sources**, the browser saves expansion for the signed-in administrator, including **Collapse all**. With no saved preference, the first non-empty group opens. With a saved preference, new groups stay collapsed. Expansion still works when local storage is unavailable, but the browser does not save it.
- **Group edits.** Clear search and the status filter, then expand a group. You can keep the source selection. **Allow group** previews only the permissions it would add, including the server gate for an MCP group. Choose **Add to draft** to stage them or **Cancel** to leave the draft unchanged. **Clear group** clears all listed permissions in that group. A name that appears in multiple sources still has one permission.
- **Exact names.** To approve a name manually, use **Approve an exact tool name**. Review shell and file permissions before granting chat access. An allowed name is not proof that the tool is installed or available.
- **First registration.** Ordinary built-in tools can be enabled on first registration, up to 512 names. Registration records a revision and audit entry without cancelling active work. It does not bypass pending or failed application. The persistent registry prevents restart from restoring manual removals. [Native coding tools](#trust-boundary), attachment-history tools, `read_variable`, publishing tools, `generate_image`, and `edit_image` require explicit approval. [Image editing](../apps/bot/README.md#image-generation) uploads selected Telegram images to ChatGPT. Approving text-only generation does not permit these uploads.
- **Backend changes.** The bot keeps existing non-coding tool permissions. It restores saved coding permissions for the selected backend in order, up to the 512-tool limit. It retries the remaining permissions at startup when space is available. This can restore a previously approved host `bash`. Review permissions before you resume chats.
- **MCP permission impact.** When you change a server permission, **Review and save changes** lists the known tools that gain or lose permission on that server. The review checks both the tool and the server against the saved and draft policies, including names outside the current view. For example, allowing a server with two already approved tools is one edit that permits two tools. Only a successful discovery for the current applied revision establishes which tools belong to a server. Otherwise the review shows **Tool inventory unavailable**, not zero changes. Applying settings clears discovery results. To see affected names again, use **Test & discover** on **MCP servers** before editing permissions. The review never tests connections. If a connection test loses its response, the directory removes names reported only by that server. Saved and draft permissions remain editable.
- **MCP execution.** Allow both the server and the exact published tool name. A connection test or discovery records names without enabling them. `direct`, `codemode`, and `hidden` control exposure, not permission. Changing a credential cannot authorize a call.
- **MCP servers** manages configuration, enabled state, masked secret replacement, explicit tests, and discovery. Its read-only permission summary identifies saved policy or policy drafts and links to Tool permissions. Viewing or navigating does not test connections or discover tools. Connection saves remain separate from policy saves.

## Editing scope and status

See [Save status and scope](#save-status-and-scope) for separate save actions. **Review approval** opens the same policy review as other edits. Nothing is written before final confirmation. **Save connection** submits only the named connection and its staged secret replacements.

- **During an operation.** Inputs are disabled so a concurrent local edit cannot be overwritten. When a foreground operation handled by the workspace fails, the error receives focus after the operation ends. Background read failures do not redirect focus. Authentication dialogs keep focus inside the dialog. Connection drafts and staged secret replacements remain available for retry. Applied-revision status does not mean the failed operation succeeded.
- **Navigation and reads.** Section navigation, Audit filtering and pagination, chat pagination, and directory retries retain drafts. Loading metadata never edits access. Reloading saved settings does not discard MCP connection drafts or staged MCP secrets. A 401 response, including from a chat request, clears sensitive drafts and shows sign-in.
- **After a failed response.** A write may already have committed. After a failed MCP save or deletion, use **Reload** to inspect the saved revision and application status without discarding the draft. For policy writes, [recover the failed save](#recover-a-failed-policy-save) instead of discarding the draft to resolve an unknown outcome. Inspect application status and use **Retry application** when available.
- **Discarding drafts.** Discard only edits you no longer need. **Discard custom endpoint draft** restores the endpoint editor's initial values, or clears it for a new endpoint. It does not change staged policy edits or saved settings. The browser warns about pending edits on tab close or browser reload, and sign-out requires confirmation. Closing the tab still loses drafts.

### Current API limits

- Authenticated `GET /api/chats` returns **directory metadata only**: `Chat[]`, each with `id`, `name`, and `type`. Results are in ascending numeric ID order, up to 100 per page and 1,000 stored rows. Optional `q` searches literal name text or an exact complete ID before pagination. Search text is limited to 128 characters; `%`, `_`, and backslash are literal. Blank search is unfiltered. Optional canonical `id` performs an exact lookup and cannot be combined with search or a nonzero offset. Invalid, duplicate, or unsupported parameters are rejected. No directory request queries Telegram or Pi storage.
- Use `GET /api/settings` for the full saved policy, including approvals and pauses. `PUT /api/settings` takes `{ revision, policy }`. Use the [current policy schema](../packages/policy/src/index.ts), not the legacy `defaults` and `chats` fields. A valid write with a stale revision returns 409. Reload and [review conflicts](#recover-a-failed-policy-save); do not replay an old policy.
- `policy.slashCommands` contains `paused` (boolean) and `enabled` (unique command IDs without `/`, stored in menu order). An empty array selects nothing. Omitting the entire field on PUT preserves the stored value. Partial objects, extra keys, unknown IDs and duplicate IDs are invalid.
- The persistent status bar shows saved application state and each browser draft scope. With policy edits, it adds one count, one review action, and a discard action. The review lists changes across sections. **Discard settings changes** restores the last loaded policy only; MCP drafts and unfinished editor input remain unchanged. Applied-revision status does not mean that browser drafts were saved.
- Search popovers and model, thinking, and advanced-setting dropdowns close when their section becomes inactive, including browser back/forward navigation. Escape returns focus to the trigger; section navigation does not restore focus to a hidden trigger. Provider and Model search keeps focus in the combobox for arrow navigation and Enter selection. Results do not add Tab stops; Tab and Shift+Tab close the picker and continue in the trigger's normal tab order. Provider and model picker buttons include the displayed selection or fallback text in their accessible names. The shared chat selector uses labelled search and ordinary focusable selection buttons, not a custom keyboard overlay. Section editors retain drafts during navigation.
- Audit activity uses server offset pages of up to 100 records. The server retains at most 10,000 audit records and returns the latest 10 environment access reviews. The filters described above run on the server. There is no exhaustive client-side search.
- MCP inventory returns masked markers, not editable command, URL, or argument values. **Edit fields** starts an empty patch in the guided editor; enter only fields to change. Omitted fields are preserved. The advanced editor shows the same JSON patch. If an MCP draft exists, confirm its discard first. Typing a server name keeps the current JSON draft, including when an intermediate name matches an existing server. Omit `env` or `headers` to preserve that map. A supplied JSON map replaces the whole map: include every key to retain with `null`; omitted keys are removed. An empty map clears all entries. Masked replacements preserve existing keys when JSON omits that map. Connection tests record discovered names without enabling them; explicitly approve exact tool names and the server gate before execution.
- Provider authentication availability is not remote verification. No remote check, authentication interaction, or billable model request starts automatically. Real device enrollment and provider acceptance require separate administrator checks.

## Model providers

Open **Providers & models** for the [model setup steps](#model-setup-save-boundaries). The main list includes configured and policy-referenced providers, including unavailable saved references during edits. Enter a provider name or ID to see managed matches and a separate **Available to add** list. Credential filters apply only to managed providers. **Add provider** searches the full catalog. Opening setup does not save changes or select a bot model. Switching providers with unfinished endpoint edits requires an explicit discard decision.

Connection owns authentication and custom endpoint configuration. Save endpoint configuration and apply it before authentication. Provider credentials remain in Pi's existing store; the browser never receives existing keys or refresh tokens. Some providers require trusted-host credentials rather than browser API-key/OAuth setup. Authentication does not add a model to the policy or select it.

**Check authentication** checks local credential availability only. It does not generate tokens, verify remote entitlement, or run a model. Custom **Discover custom models** checks a bounded model-list endpoint, not generation or model capabilities. Endpoint/protocol draft changes invalidate that result. No check or OAuth flow starts merely by viewing a page.

**Allowed models** covers all providers. Adding a model changes the policy draft, not the current selection. Removing the selected model clears **Bot model** and resets **Thinking level** to `off` in the draft. Restoring its permission does not reselect it. To leave a model allowed but stop using it, choose **Clear bot model → Clear model in draft**. Review and save before the change takes effect.

A selected model must be on the allowed list, and the thinking level must be supported. Resolve missing inventory, provider, or authentication problems here. The bot does not substitute another model. Leaving the bot model unset blocks Telegram model turns, GitHub mention replies, and issue analysis, even with valid credentials.

Custom endpoints support the existing OpenAI Completions, OpenAI Responses, Anthropic Messages, and Google Generative AI protocols. Provider IDs cannot contain slashes; model IDs can. Editable model metadata is configured, not discovered capability. Numeric zero cost placeholders do not establish free usage. Public HTTP(S), DNS, credential/redirect rejection, streamed byte/time limits, and non-routable-target rejection remain enforced; custom transport uses SSE, not WebSocket.

Removing credentials or endpoint configuration requires replacing dependent model references first. Removing a stored credential does not remove ambient credentials or revoke an upstream token. Removing a custom override can restore built-in behavior; no silent model fallback is selected by the editor.

## Runtime secrets and variables

**Secrets & variables** starts with tabs, name search, Add, and Name/Configured state/Updated/Actions rows. Empty inventory, no matches, and failed metadata reads have separate states. Saved secrets are encrypted and write-only: replacement starts blank, Keep unchanged cancels that edit, and deletion has its own confirmation. No fake value is loaded. Replacement focuses the blank field. The draft status, warning and save or cancel actions stay in the same form. Variables are public runtime data readable through authorized `read_variable`; they are not a credential store. Writes grant no tool or server access.

Provision the host-only `ENCRYPTION_KEY` before entering credentials. Missing/wrong keys lock secret operations, not administrator login or variable management. Saving and applying a value changes the next operation without restarting the bot; application cancels active model work and replaces old MCP connections. A committed write with failed application remains saved: retry application, not the secret submission. Unknown network outcomes require explicit safe metadata reload before another replacement.

For GitHub CLI authentication, open **Manage GitHub connection** on Secrets, or **Manage GitHub connection** on GitHub mentions, then use **Connect GitHub** in the shared panel. This is one credential store and one active flow, not mentions-only credentials. Configure the deployment-owned OAuth App's public Client ID, consent to `repo`/`read:org`, authorize the device code at GitHub, then explicitly save the verified account. Expiring tokens refresh before authorized `bash` calls. The encrypted refresh companion is server-owned and is not exposed by generic secret or MCP controls. The existing manual `GH_TOKEN` PAT controls remain available.

A saved account and current application status are separate. Recover lost replies with **Reload GitHub status**; retry only application after a committed failure. Disconnect/reset explicitly removes both credential entries, including orphan/collision data, but does not revoke GitHub authorization. If `bash` is enabled, every active chat can use the shared GitHub account. Only QEMU uses a scoped placeholder. Native `bash` and `/bash` receive the token; `just_bash` does not. Connection does not grant access or prove repository entitlement. See [setup, refresh, recovery, and trust limits](runtime-config.md#github-cli-authentication).

Runtime secret storage was introduced in v4 and GitHub mention author settings in v5. The current admin database uses [schema v6](#upgrade-to-admin-schema-v6). See [runtime configuration setup, migration, backup, recovery, verification, and deployment handoff](runtime-config.md). Back up the master key separately from state. Same-user tool access is not isolated.

## GitHub mention authors

Open **GitHub mentions** to manage the GitHub authors who may trigger automatic replies. The status summary uses saved policy, local credential metadata, and application state; author drafts are separate. Prior verified account metadata is not current worker, model, or delivery health. Enter one GitHub username without `@`, select **Add username**, then select **Review and save changes → Save changes**. Names are saved in lowercase and compared without case. Additions and removals remain drafts until saved; **Undo removal** restores a staged removal. An empty saved list disables this channel. The previous `?section=GitHub+notifications` URL opens the renamed page.

The allowlist checks the **author of the mention**, not a Telegram recipient or repository owner. When an allowed author directly mentions the account authenticated by `GH_TOKEN`, Sumire replies on GitHub. Other authors are ignored. Telegram chat access and tool permissions are not required and are not granted by this list.

Use **Manage GH_TOKEN** to configure the shared encrypted secret. The token must permit Notifications API reads and comment writes in the relevant repositories. Select an allowed bot model with an authenticated provider in **Providers & models** before use. Configured state does not prove upstream acceptance.

Edits use normal validation, review, audit, revision/application, and conflict recovery. Concurrent allowlist drafts are not combined automatically. Removing an author blocks pending and future delivery while access is denied; it does not delete existing GitHub comments or transcripts. Allowing `bash` gives all active chats separate access to the shared account.

Schema v5 clears legacy Telegram recipient IDs instead of interpreting them as GitHub usernames. Review and apply the new GitHub allowlist after migration. No host environment or GitHub Actions configuration is added. See [setup, supported sources, recovery, and trust limits](runtime-config.md#github-mention-replies).

## MCP configuration and secrets

Only the administrator can change MCP commands, endpoints, environment fields, headers, timeouts, and exposure rules. Starting a configured stdio server executes administrator-supplied code. Connection tests can therefore have startup effects even though they do not invoke tools. Stdio connection tests use the bot working directory, including as the base for a relative server `cwd`.

Use **Delete** beside an obsolete MCP entry to remove its configuration and inline credentials, then apply the change. Referenced runtime secrets and variables remain in the shared store; manage them on **Secrets & variables**. First remove that server from **Tool permissions** and save. Review any remaining tool names for the removed server. Deletion checks the saved revision, records an audit event, and frees one of the 16 server slots. A running connection test blocks deletion. Transcript files remain unchanged.

Session creation checks the saved revision before MCP discovery. Each transport start also checks the current authorization epoch, including after asynchronous process-home setup. A revoked chat, server, or configuration cannot start a stale MCP command.

The **MCP servers** page initially shows saved connections with short Add/Edit/Test actions. Configured enabled state is separate from a structured connection observation. Not tested, Checking, Succeeded, Failed, and missing/unknown observations have separate labels; only a current successful observation establishes a published-name count, including zero. Details show the observation time and saved configuration revision. Results are memory-only, are invalidated on apply/configuration change/restart, and do not claim ongoing connection health. A lost response keeps the count Unknown until safe metadata is refreshed; no test is automatically repeated. Opening an editor hides that list until the editor closes. **Add connection** starts a new draft. **Edit fields** opens an empty patch for a saved connection. The editor owns the server name, guided fields, redacted review, and save action. **Close connection editor** retains the draft; **Resume connection draft** reopens it. Replacing a dirty draft requires confirmation. Closing is not discarding. Confirmed **Discard MCP draft** clears the draft and focuses **Add connection** after rendering. Cancelling keeps the draft and current focus. Leaving the section or expiring the session cancels queued editor focus.

New connections show transport-specific fields without replacement selectors. HTTP hides command/argument fields; stdio hides the URL field. Existing connections preserve omitted values and show replacement inputs only when selected. Optional fields are under **Advanced connection fields**. **Replace enabled** selects a patch field; **Enabled after save** sets its value. Secret inputs are under **Secrets (optional)**. Closing any disclosure retains its input. Renaming a connection requires confirmation before secret replacements are cleared.

The guided MCP editor comes before advanced JSON. Both edit the same patch; the API does not return saved command, URL, argument, or secret values. **Edit fields** starts an empty patch and focuses the server name. Select only fields to replace. Advanced JSON supports secret-map operations and per-tool exposure. Invalid or unknown fields remain available in JSON for correction; they are not silently discarded.

**Review field changes** opens the optional preview of set/replaced, added, removed, cleared, and preserved fields. It shows field names, not values. Inventory exposes only configured top-level field names for this preview. The server remains the final validator. A command or URL replacement with omitted `type` clears the stored transport type and infers it again. HTTP selection removes command, arguments, working directory, and environment fields; stdio selection removes URL and headers. Preview these removals before saving. Tests and discovery remain explicit; stdio startup can have side effects.

MCP configuration supports the existing transport fields. An update preserves omitted fields. For `env` and `headers`, null preserves a named value, a literal replaces it, and an empty object clears the map. Use these maps for secrets; do not put secrets in commands, arguments, descriptions, names, or URLs. Ordinary inventory responses show configured markers and field names, not existing secret values.

MCP may depend on private Docker endpoints. Existing MCP HTTP protections remain separate from the public-only custom model provider policy; do not assume MCP endpoints are public-only. Redirects never forward administrator credentials.

## Trust boundary

Pi calls `read`, `write`, `edit`, and `bash` on both [coding backends](gondolin-sandbox.md#vm-backend). QEMU runs these tools in disposable VMs with per-chat mounts and scoped shell credential placeholders. Native provides no VM isolation and has a separate offline `just_bash` tool. Use it only for trusted chats.

In **Tool permissions**, the five native permissions start off. [Coding grants are separate for each backend](gondolin-sandbox.md#native-upgrades-and-rollback). Each grant applies to all active chats, including calls through CodeMode.

- `read` permits reads from the current chat’s `/workspace`, the [authorized live canvas](#canvas-working-files) and enabled skills under `/skills/<name>`.
- `write` permits writes in either mounted workspace. `edit` independently permits reading and modifying existing workspace files.
- `just_bash` runs offline. It can read enabled skills and read and write both mounted workspaces even if all three file tools are off.
- **`bash` runs unrestricted host commands as the bot user.** It can access other chats’ files, all canvas directories, the network and configured GitHub and Otter credentials. If the [direct Telegram `/bash` command](../apps/bot/README.md#direct-shell-command) is enabled and not paused (the default), anyone in an active chat can also run host commands without Pi. Disable `/bash` before granting `bash` if you want Pi-only access.

[Existing native files stay in place](gondolin-sandbox.md#native-upgrades-and-rollback). Use relative paths across tools. Only restricted tools use the virtual `/workspace` and `/skills` paths on native.

Neither backend restricts MCP or other host capabilities. An MCP working directory and explicit environment do not restrict access to files readable by the bot user. Sumire does not inject stored model provider credentials into tool or MCP environments, but trusted host processes can still access same-user state. Do not grant unrestricted host capabilities to untrusted chats.

## Backup and recovery

Before changing versions, reserve a maintenance window. Privately record the current image digest, schema version, applied revision, and approved and disabled IDs. Keep the compatible image available.

1. Stop intake of new work, including Telegram requests and scheduled or background work. Drain running and queued work and all pending replies, uploads, and publications. Reconcile uncertain deliveries first. Closing HTTPS ingress alone does not stop polling. Ordinary shutdown preserves admitted work; it does **not** drain it.
2. Stop the sole bot process from the repository root with `docker compose stop sumire`. Keep ingress closed. Never use `docker compose down -v`.
3. Take a consistent stopped-service backup of the full state volume. Include `.telegramagent/admin.sqlite`, every chat's session database and SQLite sidecars (including WAL where present), reply indexes, workspaces, outbox records and referenced files, pending media, Pi's `auth.json`, model store, and other service state. Include the matching [public project volume and private project state](#project-recovery), even if builds are disabled. Do not copy only the main file of a live SQLite database.
4. Protect the source MCP configuration and bootstrap secrets. Back up the **matching** `ENCRYPTION_KEY` separately from the database. Restrict access to all copies and keep them out of Git. Rehearse restoration on disposable copies with external effects disabled, never with two owners on production state.

### Upgrade to admin schema v6

**Before starting the new image, complete the [backup and drain steps](#backup-and-recovery).** Migration advances the authorization epoch, the number that identifies which permissions authorized a request. This invalidates pending work authorized under the old epoch, even for a chat that stays enabled. The admin schema version is independent of [Pi Durable storage and session document versions](pi-durable-native-upgrade.md).

New installations create v6 directly. For existing settings, startup runs the following changes in **one SQLite transaction**:

1. Complete earlier migrations, including retiring `statusNotifications` when present and replacing legacy GitHub Telegram recipient IDs with an empty author list. Strictly validate the old policy. A validation failure rolls back the transaction, including the schema version.
2. For tools, skills, MCP servers, and allowed models, keep only names in **both** the old shared default list and its global limit. A null default list is empty. Keep the effective shared model and thinking level (or `off` for missing thinking). Disabled providers cannot supply an allowed model. No valid shared selection means `model: null`, even if a chat or credential suggests a model.
3. Keep approvals, preserve pauses for approved chats that were disabled, and compare the new settings with **each approved ID's** former effective settings, including IDs outside the directory. Pause a previously enabled chat if it gains **any** tool, skill, server, or allowed model, or if its selected `provider/modelId` changes, including to or from no model. A narrower list or a thinking-only change does not pause it if its model stays the same. An unapproved chat stays unapproved.
4. Remember tool and skill names from every old layer, including chat-specific entries. Restart cannot mistake them for new names and re-enable a manual removal. Record the migration in the audit log, increment the policy revision and authorization epoch, and mark application pending. A successful restart on v6 does not repeat the migration.

### Operator and administrator handoff

1. **Operator:** Start one owner on the retained state with normal traffic held back. On a consistent, protected copy of the upgraded `admin.sqlite`, check that `PRAGMA user_version` returns `6`. In **Audit log**, expect one `system` record for `settings.shared-policy`, result `migrated`, target `paused:N`. Use **Other exact value** if the operation is not listed. **N counts newly paused chats only**, not previously disabled ones. A fresh installation has no conversion entry. Separate registration or import events may advance the revision again.
2. **Administrator:** Compare **Chats** with the pre-upgrade approvals and disabled IDs. Review **Providers & models**, **Tool permissions**, **Skills**, MCP connections, and GitHub authors. If the bot model is unset, explicitly select an allowed model and compatible thinking level before expecting responses. Save any corrections. A successful application alone does not mean a model is configured.
3. **Administrator:** For each paused ID, decide whether **all** shared permissions and the current model are acceptable. Resume only reviewed IDs in **Chats**, review the changes, and save. Keep other IDs paused or revoke them. Check schedules separately. Do not approve a pending `/allow` request as a workaround: it can resume the chat.
4. **Operator and administrator:** Verify successful application and matching saved/applied revisions in **Revision details**. Check approved, paused, and denied access, preserved conversation history, and restart persistence before reopening traffic. Use [separately authorized live checks](#external-acceptance-handoff) for delivery and provider acceptance.

### Failed upgrade or rollback

If migration fails, access is broader than expected, or settings fail to apply, keep normal service stopped. A failed application is not a rolled-back save. Inspect the saved and applied revisions; correct the cause under controlled maintenance and retry application only if the saved policy is safe.

- **No new external effects:** Stop the new process. Restore the **old image and its complete matching pre-upgrade backup together**, including the corresponding key. Never open v6 with a pre-v6 image or change the version number by hand.
- **Any new or uncertain external effects:** First compare delivery receipts, outbox acknowledgements, and actual Telegram sends, GitHub replies, publications, or other writes. Blind rollback can duplicate them or restore revoked access. Reconcile before restoring; prefer a forward fix when safe replay is not possible.
- After recovery, check the schema against the restored image, approved and disabled or paused IDs, saved/applied revisions, conversation history, and pending delivery state. Do not copy pending links from the newer deployment into an older backup. Revoke administrator sessions before reopening HTTPS.

### Administrator login recovery

To fix an incorrect administrator ID, use trusted host access to correct `BOT_ADMIN_ID`. To revoke all administrator sessions while stopped, delete rows from the administration database's `sessions` table using a trusted SQLite tool. Do not delete the database to log out: that would discard policies and trigger import again.

If all copies of the passkey are lost, stop the bot and back up state. Use a trusted SQLite tool to run this transaction on `admin.sqlite`:

```sql
BEGIN IMMEDIATE;
DELETE FROM passkeys;
DELETE FROM passkey_setup;
DELETE FROM passkey_challenges;
DELETE FROM sessions;
COMMIT;
```

Restart the bot, then send `/admin` from the configured administrator's private chat to register a new passkey. This removes all administrator credentials and sessions, but retains policies, provider settings, audit records, and transcripts. Do not edit the live database while the bot is running.

If an older database contains the retired `statusNotifications` field, startup archives the original settings row privately and removes that field from active policy. Verify that settings apply successfully after startup. Do not use the archive as a backup or restore old notification queues without a separate review; an older notification-capable image can resume delivery.

Older upgrades can also affect administrator login. Schema v2 retired Telegram login and revoked old Telegram sessions; v3 added pending chat approval requests and access reviews. Always restore the matching state for the image. Older access rules can broaden group access.

## Development and verification

Use Node.js 26.15.1 or newer from the repository root:

```sh
npm ci
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
npm run test:browser --workspace @narumitw/sumire-admin
```

After building, `node apps/bot/scripts/check-admin-local.mjs` runs a real Chromium test against the local HTTP server. It checks virtual-authenticator registration and sign-in, Secure cookies, CSRF rejection, logout, pending-request reload, explicit chat approval, and database-only access. It uses temporary state and no live Telegram or provider requests. Chromium must be installed through Playwright.

`node apps/bot/scripts/check-admin.mjs` runs an offline HTTPS smoke test with temporary certificates and state. It checks production assets, session and CSRF enforcement, logout cookies, and restart persistence. It does not use real bot credentials or contact Telegram or providers. In Compose, use an isolated test override with no environment file, persistent volumes, published ports, or external network.

The browser suite uses API fixtures and a strict-port development server. It includes a Chromium virtual-authenticator registration and sign-in flow. It does not prove real device enrollment, real provider OAuth, or public TLS. For a local authenticated session, use the production build at the default localhost origin. For remote access, use the configured HTTPS origin. Keep Secure cookies and all authentication checks enabled.

### External acceptance handoff

Historical and fixture checks do not establish production acceptance for the current release.

| Responsible role | Prerequisite and action | Expected result and unverified behavior |
| --- | --- | --- |
| Administrator | On the configured HTTPS domain, check real Passkey registration, sign-in, denied access, lost-Passkey recovery, and `/admin`. Confirm a test `/allow` request for a paused ID only after reviewing the resume warning. | Only explicit authenticated approval resumes access. Verify approved, paused, and revoked chats after application. Real Telegram and Passkey acceptance require deployment checks. |
| Administration reviewer | On desktop and a narrow screen, use the keyboard to search and page the single access table, stage an ID, pause, resume, revoke, undo, and cancel review. Inspect a loaded chat in Conversation logs and view Audit log separately. | Full IDs and saved/draft states stay readable, including missing metadata. Cancel does not write. Reading records does not start work. Check English, Traditional Chinese, and Japanese. |
| Provider account owner | With separate authorization, use two test chats to check the same bot model and thinking level after a change, a restart, and a reply fork. | Both use the selected model; their histories and workspaces stay separate. Test credentials and local status alone do not establish remote acceptance. |
| Three.js deployment operator | Use authorized staging with an HTTPS `SUMIRE_ORIGIN`, an isolated [worker](../packages/three-projects/resources/README.md#offline-smoke-test), a test chat and assets cleared for publication. Verify the deployed backend, skill and tool settings. Rehearse backup and [project recovery](#project-recovery). | Record worker runs, revisions, Telegram message counts and restart results. Expect one canvas link per new work, both render checks per stage, no checkpoint notifications and no readable project files after withdrawal. |
| Live canvas operator | After separate approval, test Native and QEMU workers in an isolated Telegram group with two accounts, two same-name canvases, another topic and an anonymous viewer. Use synthetic assets, not real chat imports. | Check cross-member edits via the original message and a linked reply, isolation from other canvases and topics, creator-only Telegram withdrawal, and a restart with unpublished changes. Only the verified release should reach the viewer. Offline tests do not prove live operation. |
| Three.js skill reviewer (optional) | With model costs approved, compare both skill versions in isolated sessions using the same model and prompts. Simulate delivery without publishing. | Check skill loads, tool order and replies. Wait for delivery before writing files, preserve unrelated edits after rollback, never publish code-only requests and never report completion if the final build fails after a checkpoint. |
| Authorized Three.js tester | In staging, use a real model for a code-only question, a private preview request, a simple 3D work without publication instructions and a complex one. Watch the same link in two visible tabs. Request an edit and rollback. | Code and private previews must not publish. The simple work should get a canvas link without a permission question. Record skill use, whether checkpoints show meaningful changes, the final appearance and the restored final. Tabs can skip revisions. Fixtures cannot establish model choices or visual quality. |
| Deployment operator | Follow the [v6 handoff](#operator-and-administrator-handoff) in an approved maintenance window. Rehearse backup restoration and rollback on isolated copies. Check ingress, safe revocation during work, and restart persistence. | Schema, migration count, approval and pause lists, applied revision, and history match expectations. There are no repeated migration events, duplicate deliveries, or restored revoked grants. |

Record sanitized outcomes and administrator acceptance before claiming production readiness. Keep credentials, backup contents, private URLs, and conversation content out of repository records. Do not substitute fixture results or plan deletion for these checks.
