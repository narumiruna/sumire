# Sumire

Sumire's Telegram bot service, built on Pi and isolated under `./apps/bot`.

## Runtime stack

- `@earendil-works/pi-durable` and `@earendil-works/chord`: persistent conversations, generation/tool tasks, retries, compaction, steering, follow-up, forks, cancellation, and recovery.
- `@earendil-works/pi-coding-agent`: shared ModelRuntime/OAuth, Agent Skills discovery, image-capable coding tools, and the native codemode sandbox; the bot does not create an AgentSession.
- `@earendil-works/pi-agent-core`: official agent message and event contracts.
- `@earendil-works/pi-ai`: provider/model and media primitives.
- `@narumitw/sumire-progress`: repository-owned Pi package for structured multi-step progress.
- `@narumitw/sumire-pi-url-reader`: repository-owned Pi package for agent-driven public URL loading.
- [`@narumitw/sumire-pi-threejs`](../../packages/pi-threejs/README.md): Pi Durable tool factories and the `create-threejs-project` skill.
- grammY: Telegram Bot API.
- Biome: formatting and linting.
- `@firecrawl/anydoc`: isolated local document-to-Markdown conversion without hosted OCR.
- `@narumitw/otter-cli`: non-interactive Otter expense management used by the bundled Agent Skill.
- Vitest: tests.

There is no custom agent loop and no Vercel AI SDK. The bot handles Telegram routing, per-chat sessions, authorization and delivery.

## Current implementation

Available now:

- private chat and group mention/reply routing
- default, on-demand reading of newly indexed images from allowlisted Telegram channels via Pi's `read_image` tool
- allowlist and bot-loop limits
- `/start`, `/help`, `/id`, `/allow`, `/cancel`, and `/reset`
- admin-only private `/admin` to open the WebUI, without requiring chat approval or model credentials
- `/f` article rewriting and Morsel publication in Taiwan Traditional Chinese
- `/t` market-data queries for Yahoo Finance stocks/crypto, TWSE stocks, MAX crypto pairs, Frankfurter reference rates, and Bank of Taiwan TWD quotes
- `/bash` for direct host Bash commands on the native backend
- isolated Pi Durable SQLite storage per Telegram chat, with restart recovery
- Pi-managed retry, compaction, steering, follow-up, abort, tool loop, and persistence
- Pi's `read`, `bash`, `edit`, and `write` coding tools and native-only `just_bash` in authorized chats
- default Pi codemode for JavaScript tool orchestration with a host-owned deadline
- `instructions/APPEND_SYSTEM.md`, `instructions/SOUL.md`, and filtered Agent Skills, including Otter expense management
- bounded Telegram image, document, and locally transcribed voice/audio input
- stable group main conversations, checkpoint forks for group replies to user or bot messages, and isolated article conversations
- public HTTP(S)-only URL loading as a Pi tool, with automatic source-aware extraction and bounded output
- Morsel rich-rendering tool and mandatory routing for general replies over 1000 characters (excluding `/t` market data and `/bash` output)
- Three.js projects with permanent live links, automatic publishing and WebUI visibility controls
- live multi-step progress as the first Telegram reply
- Native Telegram Rich Message delivery with a 1000-character general reply limit and a separate bounded `/t` delivery path
- secret-redacted logs

## Requirements

- Node.js 26.15.1 or newer
- Linux x86_64 with glibc for the production AnyDoc native adapter
- Telegram bot token
- For model requests: a bot model selected in the WebUI and provider credentials configured there or already available to Pi
- Playwright Chromium for source-aware browser fallbacks
- Git and OpenSSH client tools (`ssh`, `ssh-keygen`) for repository cloning and SSH key generation outside Docker

## Install and run

**Before upgrading**, follow the [admin schema v6 procedure](../../docs/webui.md#upgrade-to-admin-schema-v6). Stop new work, drain tasks and replies, then stop the bot and back up all state together. The policy migration invalidates pending work under the old authorization epoch. It keeps approved chats paused if already disabled and pauses others that would gain permissions or change models. Check the migration count in **Audit log**, review the shared settings, and resume only the intended chats. Never open v6 with an older image.

Before the first start outside Docker, set `enabled: false` on the `chrome-devtools` entry in the root `mcp.json`, or set its `command` to `npx` and its `args` to `["-y", "chrome-devtools-mcp@latest"]` and remove its `env` field. The `npx` command requires an installed Chrome. The bundled launcher uses paths that only exist in the container.

From the repository root:

```bash
cp .env.example .env
npm ci
npx playwright install chromium
npm run build --workspace @narumitw/sumire
npm start --workspace @narumitw/sumire
```

The scripts run from the repository root and load its `.env`; workspace-local `.env` overrides are not loaded. Paths such as `instructions`, `skills`, and `.telegramagent` resolve against the application root. Both coding backends use `/workspace` for the current chat, but store files separately. QEMU is the local default. To run it outside Compose, install the [VM dependencies and guest image](../../docs/gondolin-sandbox.md#image-and-deployment). Native offers restricted file tools, offline `just_bash`, and a separately authorized host `bash`. Native Three.js project tools require the packaged Docker runtime; a standalone HTTPS WebUI can still display stored JSON scenes. The bot uses Pi's system prompt builder. On native it replaces the host documentation paths and lists only readable skills. The bot renders `instructions/APPEND_SYSTEM.md` and appends it as an addendum; it does not replace Pi's default instructions. This file must contain exactly one `{{SOUL_SECTION}}` placeholder for `instructions/SOUL.md`. The Durable integration reuses the prompt builder shipped with the pinned Pi Coding Agent package without creating an AgentSession.

Pi discovers skills from `./skills` and the `pi-url-reader` and `pi-threejs` packages. In [**Skills**](../../docs/webui.md#skills), enable `create-threejs-project` to offer guidance for creating and editing 3D works. On native, Pi can load selected skills from `/skills/<name>/SKILL.md` with `read` or `just_bash`. Without either tool, the native prompt omits the skill list. Selecting a skill grants no tool permissions. Restart after changing local skills; rebuild the bot image for bundled changes.

For development:

```bash
npm run dev --workspace @narumitw/sumire -- --verbose
```

To use the `otter-manage-expenses` skill, allow `bash` and set `OTTER_TOKEN` through the ignored `.env` or another deployment secret mechanism.
The upstream skill runs the bundled `otter` CLI through Pi's shell tool, so enable `bash` only if you trust every active chat to use the configured account.
Do not commit the token.

## Telegram slash commands

Use [**Slash commands** in the WebUI](../../docs/webui.md#slash-commands) to select commands for all chats or pause them without losing the selection. All ten start selected. Saving applies the policy without a restart and can cancel active work. A disabled command, including an addressed group command or `/f` caption, does not run or reach Pi. The bot refreshes the default and administrator menus at startup and after successful policy application. Menu errors do not change authorization.

`/allow` and the designated administrator's private `/admin` use the saved command settings before chat admission. They do not grant chat access. Until the first passkey is registered, the administrator can still type `/admin` in that private chat to get a setup link. Direct WebUI sign-in remains available afterward even if commands are paused.

## Cancelling running tasks

Live pending/progress replies include an **⏹ Abort streaming** inline button, including the early `/f` source-loading status. Only the initiating Telegram user or the configured bot administrator may use it, and the chat must still be allowed by the applied policy. Bot-originated and anonymous sender-chat requests do not receive a button.

The button works even when `/cancel` is off. It uses the same chat-wide cancellation path: it withdraws pending inputs and deliveries, aborts main/reply/article work, and stops active source/audio loads in that chat. It is **not** a per-branch abort and does not affect another chat. Already completed tool side effects are not rolled back, and existing attachment transports may drain rather than stop immediately.

Each control is bound to a live request, chat, and status-message ID. Completion, failure, `/cancel`, and `/reset` make old controls unusable; an old or double-clicked button cannot cancel a later request. Controls are process-local, so buttons from before a restart report expiration rather than targeting recovered work; use `/cancel` for that work if enabled. Keyboard removal is best effort with a five-second request timeout; cleanup failure does not withhold the final answer. Both Telegram modes explicitly subscribe to `callback_query` updates.

## Direct shell command

With `BOT_VM_BACKEND=native`, `/bash <command>` requires `bash` in **Tool permissions** and an enabled, unpaused `/bash` under **Slash commands**. **This runs commands as the bot user for anyone in any active chat, without Pi or model credentials.** The command is selected by default. Turn it off before granting `bash` if only Pi should run host commands. Neither `just_bash` nor QEMU `bash` enables this command.

```text
/bash printf 'hello' > greeting.txt
/bash cat greeting.txt
```

Send the script as a text message. In a group, you can use `/bash@YourBot ls`. A bare `/bash` shows usage; it never runs the message you replied to. Forwarded commands are ignored.

The command uses the same [host Bash environment](../../docs/gondolin-sandbox.md#native-files-and-permissions) as Pi’s `bash`, with a 30-second limit including queue time. It starts in this chat’s persistent directory. Use relative paths, not the virtual `/workspace`, `/skills` or `/threejs` paths. The working directory is not a sandbox: commands can access other chats’ files, all canvas directories, the network and configured GitHub and Otter credentials. Use `/cancel` or `/reset` to stop running commands if enabled. Neither undoes file changes.

Telegram receives combined stdout and stderr as literal text. The reply includes the exit code on failure or empty output. If the reply exceeds 1,000 characters, the bot marks the omission and returns the end of the output. Redirect large results to a workspace file to keep them. The bot never publishes shell output to Morsel.

## Article command

Use `/f <內容>` to reorganize text into a coherent Markdown article in Taiwan Traditional Chinese. A bare `/f` can reply to a text message, public URL, image, or supported document. Every `/f`, including in private chats, uses a fresh native conversation, not a `newTurn` in a shared conversation. It does not fork main or import group history or passive context. `/f` takes priority over reply routing: the replied message selects article source material only. Reply and media inputs retain bounded context assembly and chat-wide cancellation. Source loading does not hold the main conversation's submission gate. For `/f`, up to four distinct URLs explicitly present in the command or replied message are loaded concurrently with the bounded public URL loader before the article is submitted to Pi; the combined extracted content is capped at 12,000 characters and all sources share a fixed 3,600-second deadline (with no hidden 30-second cap). A `正在載入文章來源…` status appears before URL loading and is reused for Pi progress and final delivery; failure or cancellation replaces that status. If any source URL fails or the configured character budget is too small for the number of URLs, `/f` reports the failure without publishing an incomplete article. Cancellation stops in-flight loads. Pi writes the article from the loaded, untrusted source context without reloading those URLs. Ordinary requests remain agent-driven and use `read_url_content`; Telegram does not prefetch them. Both paths use `createBotUrlLoader` for the same source selection, fallback, limits, and URL safety checks. YouTube links use captions first, then audio transcription. The tool description exposes this capability to Pi; the system instructions require a current tool result before reporting that a URL or its captions cannot be read.

The blog post request preserves material information, forbids new facts, uses specific emoji section headings, and limits each section to 1,000 characters and the complete article to fewer than 5,000 characters. Sumire publishes every successful `/f` result to Morsel and replies to the triggering message with only the article URL. `MORSEL_API_KEY` is therefore required for `/f`; if publication is unavailable, Sumire withholds the generated article and returns a short error.

## Market-data command

Use `/t` with one or more whitespace- or comma-separated symbols:

```text
/t AAPL          # Yahoo Finance stock
/t NVDA          # Includes a pre/post-market price when that session is active
/t 2330          # TWSE/TPEX stock
/t 2330 NVDA     # Taiwan and US stocks in separate groups
/t 00980A        # TWSE active ETF
/t 2881A         # TWSE preferred share
/t BTC-USD       # Yahoo Finance cryptocurrency pair
/t BTCUSDT       # MAX Exchange cryptocurrency pair
/t USD           # Frankfurter USD/TWD reference rate and Bank of Taiwan quotes
/t JPY/TWD       # Frankfurter JPY/TWD reference rate and Bank of Taiwan quotes
/t TWDJPY        # Frankfurter TWD/JPY reference rate and reversed Bank of Taiwan quotes
/t USD/JPY       # Frankfurter USD/JPY reference rate
```

A request accepts at most 10 unique symbols. Bare supported three-letter currencies are treated as foreign-currency queries against TWD. Supported fiat pairs can be written as `TWDJPY`, `TWD/JPY`, `TWD-JPY`, or `TWD_JPY`. Every fiat query returns the Frankfurter v2 daily reference mid-rate. Pairs involving TWD also return Bank of Taiwan spot and cash quotes; reversed TWD pairs are calculated from the bank's published quote and clearly marked. MAX-like suffixes are matched against the MAX markets catalogue; symbols absent from that catalogue (such as `GBTC`) fall back to Yahoo Finance. If the catalogue request fails, candidates still try Yahoo; the original MAX error is retained when no fallback returns data. Failures querying listed MAX markets are not retried through Yahoo.

Stock and cryptocurrency results use compact three-column Markdown summaries through Telegram’s native Rich Message API: symbol, current price, and signed percentage change. Each source/currency group has its own bold heading (`Yahoo｜USD`, `TWSE｜TWD`, etc.); currencies and sources are never mixed. Yahoo session labels (`盤前`, `交易中`, `盤後`, `已收盤`, or `時段未確認`) sit beside the symbol, without a separate per-stock timestamp paragraph. Bare Taiwan symbols such as `0050` and `2330` retain TWSE routing and do not receive US session labels. For example, `/t 2330 NVDA` normally produces one reply with two groups. If TWSE does not provide a current price but provides a previous close, the Taiwan group uses a price column labeled `價格` instead of `現價`. The previous close is marked `前收參考` and has no percentage change.

A reply shows **one query-start timestamp**, formatted as `查詢時間：YYYY-MM-DD HH:mm（台灣）` in Asia/Taipei. This is when the request started, **not a trade timestamp or a guarantee that every provider is current**. Actual provider timestamps are displayed only inside the disclosure, separately from the query time. If native output must be split, every complete part repeats the same query-start time once.

Full names, OHLC, volume, optional bid/ask, and provider/fallback notices are collected into **one closed `詳細報價` disclosure per message**, after the query footer, using the [documented Rich Markdown `<details><summary>` syntax](https://core.telegram.org/bots/api#rich-markdown-style) without `open`. Multiple detailed groups repeat source/currency headings inside the disclosure to keep units unambiguous. Missing cells show `—`, zero values and crypto precision are preserved, and names/notices are escaped. Empty disclosures are omitted. Stock prices use at least two decimal places, retaining higher provider precision; MAX prices retain up to eight decimals. Summary values stay bold and numeric columns are right-aligned. Currency quotes retain their field/value tables, source/currency headings, dates, and conversion notes outside the stock disclosure.

`/t` never publishes to Morsel. It uses the separate native Telegram delivery path, with a conservative 16,000-Unicode-code-point source budget **including the footer, shared disclosure, and all hidden details**. Ordinary multi-source results stay together. Larger replies are batched at source-group or complete-instrument boundaries and measured as complete rendered messages, so tables and disclosures are never cut. Each part has at most 50 quote rows and 10 source sections, and each query at most 10 parts, sent sequentially as replies to the original command. Oversized output produces a bounded error rather than truncation/publication. No-match replies retain their fixed bounded notice. General AI replies, progress, and `/f` retain their existing Morsel policy.

Yahoo daily candle fields use the latest candle position; missing fields are omitted rather than carried forward from an older session. During an explicit active pre-market or post-market period reported by Yahoo, `/t` additionally requests the free Chart endpoint with `interval=1m&range=1d&includePrePost=true`. It selects only the latest aligned price point from that same period, never an older valid minute or another session. The visible summary carries the session next to the symbol; provider timestamps remain inside the disclosure. The actual provider timestamp is still used to validate the selected point, not replaced by query time in the data model. The latest point may be an in-progress minute rather than a completed candle. Pre/post-market percentage changes use the most recent regular-session closing price, not the previous minute or the five-day chart reference. The percentage is omitted when that baseline cannot be verified. Regular-session OHLC and minute volume are not mixed into extended-hours prices.

If the optional intraday request fails, is rate-limited, has missing latest values, or returns a point outside the active period, `/t` explicitly falls back to the regular-session/closing quote and retains its own provider timestamp in the disclosure. The visible `已收盤` label distinguishes this regular quote from a pre/post-market quote, with the detailed fallback notice available in `詳細報價`. Outside an active extended-hours period, the existing daily quote remains in use. Session boundaries come from Yahoo rather than hardcoded UTC offsets, so daylight saving time is respected. Yahoo Chart requires no new API key or environment variable, but it is an unofficial, best-effort integration: availability, delay, coverage, and redistribution rights are not guaranteed. It is not an execution-grade consolidated feed; verify applicable data-use terms before public redistribution.

## Quality gates

From the repository root:

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

Apply Biome formatting and safe fixes with:

```bash
npm run check:write
```

## Session storage

Every chat starts with Pi Durable. Legacy AgentSession JSONL files are neither imported nor continued; upgrading starts a fresh conversation without deleting those files.

```text
.telegramagent/sessions/<chat-id>/durable/session.sqlite
.telegramagent/sessions/<chat-id>/telegram-reply-index.json
```

Sumire retains a hybrid storage layout: shared administration state in `.telegramagent/admin.sqlite`, and one Harness with independent SQLite storage for each loaded chat. A chat's conversations, historical forks, tasks, documents, and outbox stay in that chat's database. Pi Durable supports multiple conversations per Harness and SQLite table prefixes; separate chat files are a Sumire design choice, not a Pi requirement. See the [storage decision and regression evidence](src/agent/durable/README.md#storage-decision).

The Harness owns generation, tool scheduling, retries, compaction, and storage. The bot stores a stable chat-session identity, main/active conversation identities, conversation-scoped progress/codemode documents, and request-owned delivery metadata. Main, reply, and article conversations share the same chat Harness and storage owner. They are not separate processes or security sandboxes. SQLite uses WAL mode with `synchronous=NORMAL`: process crashes are recoverable, but the newest commits may be lost on power or host failure. Each database has one active Harness owner in one bot process; SQLite transaction locks do not coordinate competing Pi schedulers. Do not run multiple replicas against the same state directory. Compose persists it in the `state` volume under `/app/.telegramagent`. Database separation does not provide process, filesystem, or credential isolation.

On startup, the bot reopens durable chat databases and resumes admitted work. Pending primary responses retain their source message ID, status message ID, and delivery mode, so a recovered answer replaces the saved status through the normal bounded Telegram/Morsel delivery path. Successfully delivered responses are acknowledged even when reply-tree routing is disabled. Failed deliveries stay pending for the next restart. Missing model credentials defer recovery; after provisioning credentials, restart to retry automatic delivery. A database authorization-epoch change cancels pre-change pending work before resumption. No environment allowlist can restore revoked work.

Telegram defaults to long polling. Use [WebUI → Telegram](../../docs/webui.md#telegram-update-delivery) to change modes without a restart. Both modes use the same grammY middleware and per-chat access checks. On startup Sumire reconciles the saved mode with Telegram after chat recovery. If webhook registration fails, the WebUI stays available for repair.

Webhook requests enter a private SQLite inbox before HTTP 200. A full inbox (128 waiting updates) returns 503 for Telegram to retry. Up to 16 webhook handlers run at a time. Queued payloads survive restarts. Sumire clears each payload when it claims the update, before middleware runs, and keeps a receipt per bot and update ID across both modes. Receipts older than 25 hours are pruned on intake. This prevents retry duplicates, not all message loss: a crash after claim but before durable submission can interrupt a message. Do not replay uncertain commands automatically. Protect `admin.sqlite` and backups as private chat data.

Sumire sends a private Telegram message to `BOT_ADMIN_ID` after startup and during graceful shutdown. Shutdown stops update intake and sends the notice. Sumire waits for active webhook handlers to finish before closing sessions and stores. Updates that have not started stay in the inbox for the next startup. The administrator must first open a private chat with the bot and send `/start`. Notification failures are logged and do not prevent startup or shutdown; each notification has a five-second timeout. Forced termination (such as `SIGKILL`) or a process crash cannot send a shutdown notification.

Graceful shutdown closes all conversation observations and request handles before the sole Harness/storage owner, without withdrawing any admitted main, branch, or article work. A model request interrupted by a crash consumes an attempt from the retry budget; with no attempts left, the run ends without an answer. `/cancel` explicitly withdraws all target-chat inputs and pending delivery intents, aborts main/branch/article work, and stops article source loads; `/reset` additionally deletes the target chat's durable storage, legacy Pi directory, and reply index. These commands do not cancel another chat. Global administration invalidation retains its existing cross-chat cancellation behavior.

Interrupted unsafe calls, including mutations, Bash, URL requests, Morsel publication, and MCP calls, are **not replayed automatically**: Pi receives an interrupted-tool error and decides how to continue. Native codemode can resume its journal without repeating completed calls. Its interrupted unsafe nested calls still return errors, and its persisted deadline and capability identity still apply. Local reads and progress updates are replay-safe. Side effects are not rolled back; a model may choose to issue a new call, so inspect effects before retrying sensitive work. See the [native Pi Durable contracts](../../docs/pi-durable-native-upgrade.md).

Telegram sends and local commits are not atomic. Recovery prefers editing the same saved status, but a crash after sending a replacement message or publishing to Morsel and before acknowledgement can duplicate delivery/publication. Recovery does not reconstruct the live progress editor or its layout. The committed progress state remains available to the model. Media download, document conversion, audio transcription, and article URL preloading are not durable until their prepared input is admitted.

### Session routing and answer ownership

- In a private chat, send a new question directly to queue a separate turn. Each question gets its own answer. Reply to a completed answer to continue from that point.
- To correct a task in a private chat, reply to its progress message. This also works for an active `/f` article. If Pi uses the correction in the same answer, Sumire sends the answer once and confirms that it included the correction. If Pi already finished that answer, the correction gets a separate reply. Sumire does not interrupt a model request already in progress.
- If the task fails before Pi can use a correction, Sumire does not attach the correction to the next question. Send the full request again.
- Addressed group messages without a reply use stable main in arrival order. A busy main does not turn an ordinary group question into steering.
- In a group, **reply to the bot's progress message for your own task** in the same topic to correct it. This works for main, branch, and `/f` tasks. It does not interrupt a model request already in progress. An explicit `/f` always starts a new article.
- Other group replies fork at the mapped checkpoint, including replies from other members (even bot admins), anonymous senders, and replies to the original user message or a completed answer. Two such replies create separate branches; neither replaces main.
- The bounded version-1 reply index maps admitted user messages to their actual durable input entry, passive messages to their actual write entry, and final bot output to that submission's answer entry. It checks the owning chat session identity and checkpoint, not only a numeric entry ID.
- In groups, replies that fork from pending input or progress/status messages wait only for that source request's necessary settlement. Input replies use its input checkpoint; status replies use its answer checkpoint. They do not wait for chat-wide idle or quote synthetic status text. An edited text answer maps the original status ID to the answer checkpoint. For generated media, retained progress and final output map to the same answer checkpoint. Correlation with an unacknowledged status send waits at most two seconds; unresolved ambiguous replies return unavailable, not progress text as article source. Unrelated non-reply input does not wait for this correlation.
- Missing, invalid, wrong-session, evicted, or disabled mappings use a fresh reply conversation with only Telegram's bounded reply context. Failed or cancelled source requests without a valid checkpoint use this fallback. It does not restore unknown history or substitute the current main leaf.
- Unaddressed group messages remain untrusted passive writes to main only. They do not start or steer a turn. Reply forks retain checkpoint history but do not copy later passive context; articles receive none.
- Existing addressing, authorization, bot-to-bot limits, and multiple-bot mention behavior remain unchanged. In a group, replying to a user message still requires addressing the bot.

Foreground and recovery select only the request's native submission `settled.answer` and validate its conversation ownership. They do not wait for idle and take the last assistant entry. Corrections have their own delivery records. Two inputs that share a native answer produce only one copy of its text and media, even after a restart. Missing or empty answers use the unavailable/no-response path; partial media remains request-owned. Recovery validates old cached answer IDs against the native submission, without automatically rerunning completed model work or external effects. Answer, progress, media, publication mode, status, and Telegram reply target stay with the original request. Acknowledgement releases delivery artifacts and idle handles, not conversation history needed for later replies.

A fixed limit of four active conversation admissions is shared by main, replies, and articles in each chat. Recovered live runs reserve slots before scheduling; interrupted outbox-before-submit intents queue for the same permits before new foreground input. Already admitted legacy runs are retained even above this limit. New work waits for capacity. Recovery scans readiness independently of delivery slots, with at most four active recovery deliveries per chat. An unsettled article does not occupy a delivery slot or block a settled main/branch response. This is not a global/provider concurrency or performance guarantee. Existing byte, time, tool, URL-safety, and policy limits remain unchanged.

`sumire.session` version 2 migrates legacy `activeConversation` to initial `mainConversation` before scheduling. It preserves chat identity, existing forks/history, pending outbox, and valid reply mappings rather than guessing an earlier main. Invalid state fails closed. The public inspector retains `sumire.session.activeConversation` for compatibility: stable main for groups, selected conversation for private ordinary chat.

Startup recovery closes idle historical chat databases before opening the next one and releases recovery-only sessions after their final delivery is acknowledged. Sessions adopted by live updates and outstanding delivery intents remain available. Shutdown during recovery does not start a Telegram receiver. Empty model answers and failed turns retain their saved delivery intent until the fallback reply is delivered and acknowledged. Recovery reuses a failed request's terminal submission without retrying the model; `/cancel` and `/reset` explicitly withdraw its pending fallback.

Pi Durable is pinned to 1.12.0 alongside the other Pi packages. Upgrade them together and rerun recovery, unsafe-tool, codemode, and fork tests. The upgrade from Pi 1.7 migrates SQLite storage and updates `pi.live` when it is written. Do not start Pi 1.7 on upgraded databases. Follow the [native upgrade, backup, and rollback procedure](../../docs/pi-durable-native-upgrade.md) before deployment. The per-chat storage path is unchanged; the session-routing release does require the version-2 session document migration. Use a consistent full-state backup, including WAL when present, and a matching image for rollback. Never blindly restore old state after deliveries or other external effects, and never use `docker compose down -v`. Already acknowledged wrong historical messages are not repaired automatically. See the [session-routing operator handoff](../../docs/pi-durable-native-upgrade.md#session-routing-operator-handoff) for separately authorized deployment, live article/main/reply checks, controlled restart, and metadata-only verification. These production checks remain unverified. Offline tests do not establish live provider/Telegram/Morsel delivery, production-image recovery, or performance results. On 2026-11-14, clean installation and all five root gates passed with Node.js 26.11.1 and npm 11.20.0: formatting, lint, typecheck, 3,864 tests across 222 files (2,101 bot tests), and build. The existing headless Admin session-field/link test also passed. Historical test results elsewhere are separate; these checks do not establish live acceptance.

## Runtime secrets and variables

Use **Secrets & variables** in the WebUI to manage `FIRECRAWL_API_KEY`, `MORSEL_API_KEY`, and non-confidential variables. Secrets use AES-256-GCM with the host-only `ENCRYPTION_KEY`; saved values are never returned to the browser. Updates become effective after successful settings application without a bot restart. Application cancels active model work and replaces old MCP connections; it does not revoke upstream keys or replay side effects. `read_variable` and newly introduced publishing tools require explicit policy approval. See [setup, one-time import, recovery, and trust limits](../../docs/runtime-config.md).

## Model configuration

`.env.example` lists Sumire's supported environment configuration. Sumire does not parse or apply `OPENAI_BASE_URL`, `OPENAI_API_KEY`, or `OPENAI_MODEL`, and does not register an environment-configured OpenAI-compatible provider. Use **Providers & models** to configure providers, credentials, one allowed-model list, and the bot model. If no model is selected or the selection is unavailable, model calls are blocked. Credentials and old chat sessions never select a fallback.

The required `BOT_ADMIN_ID` configures the WebUI at `http://localhost:17465`, even without `SUMIRE_ORIGIN` or model credentials. Send `/admin` in a private chat and open the setup URL on the computer that runs Sumire. Use `SUMIRE_ORIGIN` for remote HTTPS access. Pi owns credential discovery, precedence, and refresh. Sumire neither overrides nor removes process environment values: credentials or provider environment settings independently consumed by Pi remain Pi's responsibility. Pi's stored OAuth credentials take priority over ambient API keys, and refresh failure does not silently fall back to a key.

The bounded public URL loader and structured progress tool are bundled capabilities; policy must approve their use. The coding tools and the progress/URL tools use one **Tool permissions** list for all approved, unpaused chats. Set the required `BOT_ADMIN_ID=<Telegram user ID>` in the ignored root `.env`, then restart the bot (`docker compose up -d --build sumire` for Compose). New SQLite databases deny all chats until an administrator approves them in **Chats** or confirms a `/allow` request. Enabling a group lets anyone who can address the bot there use the shared capabilities available in groups. In an allowed chat, `/id` then reports `is_admin`, and Pi receives a per-message sender role based on Telegram's `from.id`, not the chat ID or user-supplied text. Anonymous group messages are not treated as admin. This is identity context, **not** an access-control boundary: the database policy controls chat admission and tool access. Role text in the prompt cannot authorize actions. Allow `bash` only if all active chats are trusted. Morsel is enabled when `MORSEL_API_KEY` is configured and is required for `/f` article publication and general replies over 1,000 characters; `/t` market-data replies never require or use Morsel.

After input preparation, the bot sends a `處理中…` reply before submitting to Pi. The `/f` URL preload creates its status before fetching and reuses it for the model turn. Pi activity appears in a native footer with the tool name in literal code and no arguments. Activity edits are limited to one every two seconds and retain the latest state.

- For a non-empty `update_progress` snapshot, each step stays in order in a native task list. Only `completed` steps are checked. `in_progress` and `blocked` steps retain the 🔄 and ⛔ markers. Markdown links and inline code are supported.
  - If activity and the full checklist do not both fit inline, the full checklist takes priority.
  - Clearing progress restores `處理中…` while the model works. The bot does not invent steps or completion statuses.
- When a text answer is ready, the bot stops progress edits, waits for any active edit, and replaces the original status with the answer or its Morsel link. It does not leave a separate progress archive.
  - The bot sends a new reply if there is no original status, the edit fails, or the text is identical to the displayed status and Telegram cannot confirm the unchanged message still exists. The same delivery limits apply to the fallback.
  - Generated media keeps its existing separate delivery. If a progress snapshot was successfully retained, it remains visible for that path. A cleared archive can carry the label `最後回報的進度（已清除）` if it fits inline with the snapshot. Neither version implies every step finished.
- Replies to an in-flight status do not quote its synthetic content to Pi, even if the status completes while attachments are being prepared. A reply to a status that already displays the answer retains the answer's context, even before Telegram acknowledges the edit.

Input validation, downloads, and transcription happen before the model pending reply. Article-source loading has its own early status.

With `BOT_VM_BACKEND=native`, direct and CodeMode calls to `read`, `write`, `edit`, and `just_bash` use the same virtual paths. The chat’s `/workspace` persists across calls and restarts. Authorized live requests also mount the [selected canvas](#threejs-project-files). Enabled skills are read-only under `/skills/<name>`. Chat files and attachments stay in `.telegramagent/sessions/<chat-id>/native-workspace`. Open them with relative paths or `/workspace/...`, not the old absolute host paths in conversation history.

On native, grant `read`, `write`, `edit`, `just_bash`, and `bash` separately. All five start off. `edit` can read and modify files. Offline `just_bash` can read and write both mounted workspaces without any file tool permissions. Pi’s `bash` and [Telegram `/bash`](#direct-shell-command) run on the host without these restrictions. [Review the backend-specific grants before upgrading or switching](../../docs/gondolin-sandbox.md#vm-backend).

The repository vendors the reviewed `otter-manage-expenses` skill from [narumiruna/otter](https://github.com/narumiruna/otter) and installs `@narumitw/otter-cli` as a pinned runtime dependency. The production image adds its npm binary directory to `PATH`; Compose passes `OTTER_TOKEN` from the ignored root `.env` without copying it into the image.

## Model and thinking settings

In **Providers & models**, authenticate the provider. Select a model and choose **Add to allowed models**, then **Edit bot model**. Select **Bot model** and a supported **Thinking level** (initially `off`). Use **Review and save changes → Save changes** and check application status. Removing the current model clears the selection and resets thinking to `off`; it never selects another model.

New, restored, forked, and scheduled Telegram work uses the applied bot model and thinking level. Session history, files, workspaces, tool instances, and MCP connections stay separate by chat. The bot rechecks access and permissions at execution; private-only, article, and scheduled-run restrictions still apply. GitHub mention replies and issue analysis use the same model settings under their own authorization rules.

Telegram does not provide `/model`, `/provider`, `/login`, or `/thinking` commands. Old model and thinking picker buttons cannot change settings.

`/reset` removes conversation state but preserves the shared policy and chat access.

## Polymarket

Sumire bundles the public tools from [`@narumitw/sumire-pi-polymarket`](../../packages/pi-polymarket/README.md). Each chat has an isolated client and handle registry. First-seen `polymarket_*` tool names are automatically enabled in the shared policy, like other ordinary built-in tools. Manual removals are preserved. Tools already registered as disabled must be enabled manually through **Tool permissions**. Approved tools are available directly and through codemode; saved tool references still check current policy before execution.

The bot exposes API discovery, market/event search, prices, order books, trades, public account data, rewards, analytics, Perps market data, subscriptions, and bounded handle access. It does not configure a wallet, authenticated client, private keys, or trading tools. Sessions close their handles and subscriptions on shutdown and failed startup. Network calls remain replay-unsafe in Pi Durable. No keyword routing, additional agent loop, or Polymarket environment variables are required.

Use `polymarket_api` to inspect an action before calling it. Handles are local to the active chat runtime and cannot be reused after reset or restart. See the package documentation for pagination, stream bounds, cancellation, and temporary output retention.

## Codemode

Pi's native `codemode` tool is available to allowed chats when the shared tool list permits it, with or without MCP servers. No enable environment variable is required. Sumire uses `mode: "on"`, so existing tools remain directly available. Codemode does not enable `tool_search`, classifier models, or image generation. The script's `models` namespace is unavailable.

Scripts run in Pi's QuickJS sandbox with no Node APIs, filesystem, network, or timers. They can reach registered callable tools through `tools.<name>(args)`, use `Promise.allSettled()` for independent calls, and filter results before returning them to the model. Only output explicitly returned or emitted by the script reaches the model; nested results are not independent transcript messages. Do not run dependent writes or publication operations in parallel. `store()` holds small JSON values on the current Pi branch and survives session reload. Nested coding calls use the same backend, permissions and working directory as direct calls. QuickJS does not isolate the underlying tools.

The per-script host deadline is fixed at 3,660 seconds, leaving room for a full URL load and cleanup. The host starts this deadline for each script, including nested tool work, and combines it with Pi's cancellation signal. A script's `// @options:` may shorten its deadline but cannot extend the host limit. The deadline does not cover model requests or the whole conversation turn. Abort-aware tools begin cancellation at expiry; cleanup may outlast the deadline. `/cancel` and `/reset` use the existing Pi cancellation path. Errors, timeouts, and cancellation do **not** undo completed file modifications, network requests, or publication. Inspect side effects before retrying a failed script; do not assume it is safe to replay.

Pi's existing bounds remain in place: a 256 MB VM heap, output truncation with a default 10,000 estimated tokens and full text saved to a temporary file, and a hard output ceiling of 16,777,216 characters of text plus base64 data or 100,000 output calls. Scripts may change the token truncation budget through Pi's options but not bypass its hard ceilings. Sumire does not create another VM or agent loop.

`update_progress` and `read_image` are model-only tools: Pi calls them directly, never from a script. Direct progress snapshots remain reconstructable across compaction, restart, and reply-tree navigation; direct image reads keep their image blocks. Native `read` returns text or a prepared image block. Use `image(await tools.read({ path }))` to show a file image in a script. `read_url_content` keeps its existing result contract and URL defenses; it returns JSON text, so scripts can use `JSON.parse(await tools.read_url_content({ url }))`. Both `bash` and `just_bash` return structured results; `edit` and `write` return text.

Codemode does not grant new permissions or make `bash` safe for untrusted users. The applied policy must allow the chat and each callable tool at execution, even for a saved reference; validation and durable task ownership remain unchanged. Nested URL loads still reject credentials, local/private/link-local/metadata targets and unsafe redirects, with their existing byte, time and output limits. Tool output and fetched content remain untrusted data, not authorization.

Codemode has no runtime disable switch. For runtime rollback, follow the [matching-image and consistent-backup procedure](../../docs/pi-durable-native-upgrade.md#rollback-and-limits); do not attach an older image to upgraded state or use `docker compose down -v`. Endpoint/model support and real Telegram delivery require deployment-specific verification.

## MCP servers

On first startup, Sumire imports `<application root>/mcp.json` into protected administration state. This path does not depend on the tool working directory.

- Docker Compose mounts the root `mcp.json` read-only at `/app/mcp.json`. If you customized the former `mcp.docker.json`, carry those changes over to `mcp.json` before deploying.
- Outside Docker, Sumire reads the root `mcp.json` directly. Follow the [local setup instructions](#install-and-run) for Chrome DevTools, or use `{"mcpServers": {}}` to start without MCP servers.

Edit the import file before first startup. After import, manage active connections through **MCP servers** in the WebUI. Set `enabled: false` on individual servers to disable them. In **Tool permissions**, allow both the server and the exact tool name. Discovery and exposure never grant access. These permissions apply to all allowed chats, for both direct calls and Codemode. Codemode is available without MCP servers.

Configurations support at most 16 total server entries (including disabled entries); exceeding this limit fails before expansion or connections. Server names must contain 1–64 ASCII letters, digits, underscores or hyphens; oversized names are skipped. Each server supports at most 64 combined environment/header fields and 64 exposure patterns of up to 128 characters; excess entries are skipped. Each derived credential is limited to 4,096 UTF-8 bytes. Per-entry credential overflow skips that entry; more than 128 distinct credentials or 32,768 credential bytes across accepted servers fails startup. Redaction compiles bounded literal alternatives once and replaces matches in one pass without rescanning replacement markers. Wildcards use cached literal segments, not regular expressions. Only this administrator-selected file is loaded: Sumire does not merge home or workdir MCP configuration or discover arbitrary extensions. The loader requires a regular file and reads at most 1 MB plus one overflow byte, including files that grow during reading. During first-start import, a missing or unreadable file, a file larger than 1 MB, invalid JSON, or an invalid top-level shape prevents startup. Invalid individual servers and unavailable connections do not disable healthy servers. Structurally valid unresolved stored-value references remain in administration state and become usable after their values are configured and applied. Diagnostics omit values and server stderr to avoid leaking secrets. Opening remains pending through initial discovery, even if transport initialization has finished. Its initialization timer is cleared on successful connection; directory discovery retains its separate ten-second request budget. Continuous tool-change notifications are limited to eight consecutive refreshes; exceeding the limit closes that connection without background retries. Before creating process homes, the chat's single process owner removes abandoned reserved `process-*` directories once; persisted results and active in-process homes are preserved. Correct and apply active configuration through **MCP servers** in the WebUI; manage execution permissions separately in **Tool permissions**; there is no Telegram `/mcp` UI.

The bundled `mcp.json` contains:

- `chrome-devtools`: the [Docker Chromium launcher](#chromium-in-docker-and-live-verification) over stdio. It runs `npx -y chrome-devtools-mcp@latest`, which requires npm network access.
- `firecrawl`: `https://mcp.firecrawl.dev/v2/mcp` over Streamable HTTP, with `Authorization: Bearer ${FIRECRAWL_API_KEY}`. Manage `FIRECRAWL_API_KEY` on **Secrets & variables**, not in JSON. The root environment value is a one-time legacy import source only. Missing stored values make that connection unavailable; structurally valid references remain saved and placeholders are never sent literally.

Servers support `command`/`args`/`cwd`/`env` for stdio, or `url`/`headers` for HTTP, plus `description`, `enabled`, `timeout`, `exposure` and `toolExposure`. Legacy SSE, OAuth, credential `!command` expansion, unknown fields and `deferred` exposure are rejected. `${NAME}` interpolation applies to `env` and `headers`. Use `codemode` (default), `direct` or `hidden` exposure; `toolExposure` supports exact names and ordered `*` patterns, with exact matches taking precedence. This release does not expose MCP resources, resource templates, prompts, sampling or tasks.

The Pi-owned `Harness` remains the only agent runtime. Sumire uses the public `@earendil-works/pi-mcp` client. Each MCP server with available tools has its own Pi Durable namespace. Tools with `codemode` exposure are not available as direct model calls. The codemode prompt lists the namespaces; scripts can use `api()` for declarations or use `searchTools()`, `describeTool()`, `describeNamespace()` or `ALL_TOOLS`:

```javascript
text(await searchTools("scrape", { namespace: "firecrawl" }))
text(await describeNamespace("firecrawl"))
```

Tool names follow `mcp__<server>__<tool>` normalization and deterministic hash suffixes for collisions/long names. Identifiers containing configured credentials use opaque hash aliases while dispatch retains the raw protocol name. Tool-list changes update the next discovery and model request; stale wrapper generations are rejected even when a replacement has the same normalized name. Codemode snapshots bind nested durable tasks to the selected wrapper generation; a retained script handle cannot invoke a replacement method. Missing or unverifiable generations fail closed after restart. Each chat owns separate connections, subprocess homes and Chrome profiles. Stdio processes inherit only essential system variables and explicitly configured server `env`, not bot tokens or unrelated API keys. Explicit remote browser connections or fixed `--userDataDir` arguments can bypass profile isolation: do not configure them for multiple chats. The existing workdir and filesystem permissions are still shared, not sandboxed.

Startup/discovery waits up to 10 seconds; connections may complete in the background. Initialization is bounded by the lesser of the server timeout and 60 seconds, and tool discovery by 10 seconds, 1,024 tools and 8 MB of cumulative page metadata. Discovery stops before fetching another page once a bound is exceeded; repeated cursors and duplicate raw tool names are rejected. Empty strings are valid opaque cursors; only null or absent cursors end discovery. A disconnected connection reconnects on the next codemode discovery. Each call has an absolute `timeout` (default 60 seconds, maximum 3,600), combined with `/cancel` and the codemode host deadline. Fractional seconds are rounded up once to positive integer milliseconds. Finite HTTP responses release deadline timers/listeners on EOF, cancellation or read failure; bodyless responses release them immediately. HTTP GET header waits remain bounded; successful SSE GET bodies use the transport-owned lifetime and cancellation instead of a request deadline, while retaining Pi's per-event byte limit. POST responses and GET error/non-SSE bodies retain their request deadlines. Requests are not resent after failure or process restart: all MCP executions are replay-unsafe durable tasks. Interrupted calls require inspecting external side effects before explicitly retrying. Shutdown closes connections and terminates stdio process groups, including descendants after an unexpected leader exit.

Codemode receives a bounded MCP result with `content`, optional `structuredContent` and `isError`; protocol `_meta` fields are omitted before redaction. Protocol envelope keys and content discriminants remain unchanged; only payload data is redacted. Binary bytes and MIME metadata are never rewritten; credential matches fail the call instead of returning corrupted or sensitive content. Scripts must inspect `isError` because error results resolve rather than throw. Direct calls are marked as failed. Text reaches the model with a 20 KB per-block preview; full text is saved privately beneath the chat's `durable/mcp/results/` directory. Caller cancellation and the absolute call deadline stay active through shaping and signal-aware writes; checks surround non-abortable directory/open/close operations and precede delivery. Files created by failed or cancelled shaping are removed. Raw script results and HTTP JSON bodies/SSE events/stdio messages are limited to 8 MB; individual image and embedded binary blocks are limited to 2 MB. Audio and resource links appear as text placeholders to the model but remain in the raw script result. Accepted servers' configured credential values, including literal custom auth headers, are redacted from metadata and results before persistence. Canonical Base64/UTF-8 Basic-auth pairs and their nonempty username/password components are also recorded. Derived components of up to three Unicode code points match only when adjacent characters are not Unicode letters, marks, numbers or underscores; standalone echoes are redacted without matching unrelated words such as `object` for password `b`. Longer components and full decoded pairs retain literal substring matching. An explicitly configured credential always retains substring matching even when it is also a short derived component. Embedded short-component echoes inside word-like strings are not redacted; boundary matching is not a general secret-detection guarantee. Credentials collected from invalid, disabled or colliding entries are discarded rather than changing healthy servers' metadata. Literal credential names use delimited/camel-case words and explicit combined forms, not arbitrary substrings such as `MONKEY` or `AUTHOR`; `${NAME}` interpolation always marks the substituted value for redaction. Known credential-bearing URL query parameters are rejected; supply authentication through configured headers or environment values instead. Raw tool definitions remain private and unmodified. Schema descriptions are redacted and credential-bearing defaults/examples omitted; tools whose structural schema keys, enum/const values or references contain credentials are withheld rather than corrupting validation semantics or exposing secrets. Rotate such credentials or change the server schema to make those tools available. After redaction, namespace prose and schema descriptions are limited to 4,096 characters; namespace metadata is shared across wrappers. Annotations over 4,096 serialized bytes are omitted, and cumulative published metadata stays within 8 MB per server by withholding excess tools. Redaction cannot prevent secrets supplied directly in user/model inputs or accessed through existing coding tools. Result files and session storage require normal disk monitoring and private backups.

### Chromium in Docker and live verification

The bundled Chrome DevTools entry runs `node /app/apps/bot/scripts/chrome-devtools.mjs`. The launcher resolves full Chromium through Playwright's `chromium.executablePath()`, checks executable access, then starts `npx -y chrome-devtools-mcp@latest` with `--headless`, `--isolated`, the resolved path, and disabled page-ID routing, usage statistics and performance CrUX. Missing or non-executable Chromium fails before starting MCP. There is no revision directory scan or fallback to an older browser. `PLAYWRIGHT_BROWSERS_PATH` is explicitly supplied in the server's `env` because stdio does not inherit arbitrary bot environment variables.

The Docker download and OS-dependency stages both use the Playwright CLI installed by `npm ci`, so `package-lock.json` determines the browser revisions. Both full Chromium (MCP) and headless shell (URL loaders) are installed. An offline image-build check verifies a real headless launch as the non-root runtime user. URL-content keeps its existing `chromium.launch({ headless: true })` behavior; URL-tool delegates to it. Successful automatic URL fallback is not proof that Playwright worked.

From the repository root, with the normal ignored `.env` configured:

```sh
docker compose build sumire
# No Telegram poller, production volumes or credentials are needed for these isolated checks.
docker compose run --rm --no-deps --entrypoint node --volume /workdir --volume /app/.telegramagent --volume /app/.events sumire /app/apps/bot/scripts/check-browser.mjs
# Verify full Chromium with sandbox enabled under the Compose seccomp policy.
docker compose run --rm --no-deps --entrypoint node --volume /workdir --volume /app/.telegramagent --volume /app/.events sumire /app/apps/bot/scripts/check-browser.mjs --sandbox
docker compose run --rm --no-deps --entrypoint node --volume /workdir --volume /app/.telegramagent --volume /app/.events sumire /app/apps/bot/scripts/check-mcp.mjs --chrome-only
```

The scripts create private temporary MCP homes/results and remove them on exit. The Chrome smoke also invokes `read_url_content` with explicit `loader: "playwright"`, asserting its loader ID and readable result without fallback. Without a filter, the smoke checks whichever enabled `chrome-devtools` and `firecrawl` entries are configured; other servers are not connected. `--chrome-only` and `--firecrawl-only` select only the named server and fail clearly if it is missing or disabled. Removing the other default server or adding custom servers does not break these checks. Firecrawl runs one bounded search when selected (requires the credentials defined by its configuration and may incur charges); Chrome-only configurations do not require Firecrawl credentials. Selected entries retain their command, browser arguments, environment, headers and policies unchanged, and invalid selected entries fail validation rather than silently passing. The smoke reads the production `/app/mcp.json` without adding browser flags.

For post-deployment verification, run `docker compose exec -T sumire node /app/apps/bot/scripts/check-mcp.mjs --chrome-only --telemetry`. This requires `LOGFIRE_TOKEN`, checks a public Wikipedia search for IANA, and exports a clearly labeled `browser.verify` span, metadata-only `Browser verification tool finished` records, and the normal `url.load` span. It invokes the deployed tools without creating an agent conversation or Telegram poller. Match the trace's `verification.outcome=success`, Chrome tool `success=true`, and `url.requested_loader=playwright` / `url.loader=playwright` / `url.outcome=success`; no prompts, page content or query URLs are exported. Without `--telemetry`, the smoke does not configure Logfire even if the token is present. This verifies browser search navigation and a known result, not universal access to search providers; Google can still require CAPTCHA on the deployment network. To verify custom server definitions, edit the Compose-mounted `mcp.json` or mount your own configuration. This changes the smoke input, not the active settings in the WebUI.

Compose follows [Playwright's Docker crawling guidance](https://playwright.dev/docs/docker#crawling-and-scraping): a non-root user plus `apps/bot/resources/chromium/seccomp-profile.json`, based on the pinned official profile with one reviewed `faccessat2` allowance for current container runtimes. The profile retains a deny-by-default syscall policy and permits `clone`, `setns` and `unshare` so Chromium can create its user-namespace sandbox; no extra container capabilities are granted. See the adjacent README for the pinned upstream source, checksum and license. The host must permit unprivileged user namespaces as well; resolving an executable path does not bypass a host sandbox restriction. Custom deployments must select this profile explicitly, and Compose must be run from the repository root. Do not add `--no-sandbox`, enable privileged containers or connect to a personal browser to make the Chrome MCP smoke pass. The URL loader's existing Playwright sandbox defaults are unchanged. Before deployment, retain the previous image ID/tag and MCP configuration, then use `docker compose up -d --no-build --force-recreate --wait --wait-timeout 180 sumire`. Recreate the container to apply seccomp file changes: Compose does not detect changes to the contents of the referenced policy file. The deployment workflow recreates the container and waits up to 180 seconds for the existing healthcheck; an unhealthy container must not report deployment success. For rollback, restore the previous image, MCP configuration and Compose seccomp policy without deleting state volumes. Verify an explicit Playwright load and a Chrome MCP call separately; inspect tool success and URL loader/outcome in Logfire without recording query text or extracted content.

MCP is additional administrator-authorized capability, not a replacement for `read_url_content` or its public-target/redirect/byte-limit checks. Chrome and other servers can reach files and network services available inside their execution environment. Restrict whitelist membership, credentials, mounts and network access; MCP annotations and fetched content do not grant permission. The browser server may collect usage statistics unless explicitly disabled in its configuration.

To disable MCP connections and subprocesses after import, disable or remove all entries in **MCP connections** and apply the changes. Codemode remains available for non-MCP tools. Keep session/state volumes; do not run `docker compose down -v`. Existing SQLite data is unchanged, and interrupted side effects must not be automatically retried.

## Provider login

Use the WebUI to configure provider credentials and OAuth login. Do not send API keys, tokens, or authorization callback URLs to Telegram. Retired `/login` commands and known callback URLs are blocked before model input and deleted when Telegram permits. The bot discards command arguments and points to the WebUI. It suggests `/admin` only to the administrator in private when enabled. It does not start login.

Keep credential storage private, writable, and out of Git. Host tools outside the coding sandbox can access files with the bot process's permissions. Do not enable them unless every allowed chat is trusted.

The reusable Pi login client and `/provider-login` extension remain in `packages/login/`.

## Share a 3D scene

Complete [project setup](../../docs/webui.md#enable-project-publishing). In **Tool permissions → Three.js scenes**, allow `threejs_open_canvas`, `threejs_build_project` and `threejs_unpublish_scene` only if every authorized user may publish immediately.

Optionally enable `threejs_read_project` to inspect the current live revision and save [private code snapshots](../../docs/webui.md#enable-project-publishing) for new builds. This also shares previously creator-only snapshots of the current live revision with eligible group members. Editing and publishing do not require this tool. Coding tools control access to working files separately. To inspect the HTML, reply to the original canvas or a linked answer and ask for the source or the published HTML.

**Live Canvas is public by default, even in private chats.** Sumire does not ask separately before publishing a requested 3D work. Anyone with the link can download the bundled files, including photo textures. If you do not want publication, say so in your request. Private previews and code samples do not use Live Canvas.

1. Ask Sumire for a new 3D work, for example: “Draw a 3D house with a red roof.” You can also ask by replying to a bot message that is not linked to a project or canvas. Sumire sends one **public Live Canvas** at `https://sumire.example.com/three/<id>`. Anyone with the link can watch without signing in. The link arrives before the work is ready. The canvas initially shows **正在創作中…** and automatically displays the first verified checkpoint or final. You do not need to reply again or confirm publication.
2. Reply to the original public canvas message or a linked Sumire answer. Even a question or a proposed change without a build stays linked. For example, the creator can confirm a [one-time import](../../docs/webui.md#canvas-working-files) by replying directly to Sumire’s question. **Any member who sends as themselves in the original approved group and topic can edit and publish**, including on existing canvases. In private chats only the creator can edit. A link or file path does not grant edit access. If the reply is no longer linked, for example after `/reset`, reply to the original canvas message. If link delivery is uncertain, Sumire cannot publish or send a replacement link.
3. Only the creator can withdraw the canvas in Telegram. Select **撤下畫布** or ask Sumire to unpublish it in the original chat and topic. After a reset, include the exact link for withdrawal. The administrator can restore public access at the same URL in [3D scenes](../../docs/webui.md#3d-scenes).

In the Telegram link message, select **開啟** to view the work or **下載** to save the HTML of the current public version. For a new canvas, wait for the first verified build. The download can include a checkpoint. The HTML loads scripts, styles and other assets over the network. It is not an offline copy. If the version changes, download the new version. Withdrawing the work stops access to its assets.

Links have no automatic expiry. A failed build, restart, `/cancel` or `/reset` leaves the canvas public, even if it is blank or shows an unfinished version. Existing JSON drawings remain viewable and can be withdrawn or restored. Sumire no longer creates, reads back or edits them through Pi tools. A new project on an existing live canvas does not modify the stored drawing.

## Publish an interactive Three.js project

Every new 3D work uses a Three.js project, even a single geometric shape. Native Docker builds need the `three-native` worker profile. QEMU uses disposable guests. Users need WebGL 2 to view the project. The canvas does not need a separate display hostname or wildcard DNS.

**Each successful live build publishes the program and every bundled asset immediately.** Include only files intended for public access. There are no Telegram screenshots or confirmation buttons for live builds.

Simple works can go straight to the final version. For more complex work, Sumire can show intermediate versions (checkpoints) at the same link. Each live request allows up to two checkpoint attempts and one successful final. The worker rebuilds the project and checks rendering on desktop and mobile at each stage. A checkpoint uses one attempt even if the worker fails. A failed final can be retried.

While visible, the canvas checks for updates about every two seconds and can skip versions. Checkpoints trigger no extra Telegram notifications.

To roll back, reply to the canvas and ask to restore the preceding **final** version, even if a checkpoint is currently public. This changes the public release, not the working files. If the project has only checkpoints, there is nothing to restore.

Standalone projects do not support checkpoints. Only the creator can update a project and confirm publication after reviewing the preview. The publication message has the same **開啟** and **下載** buttons as a live canvas. Withdrawing a canvas does not recall downloaded copies or withdraw a separate standalone publication.

## Telegram message length and Morsel

Short replies and edits use Telegram’s native Rich Message API with sanitized Markdown, including native tables, lists, quotes and code blocks. Telegram performs the rendering; Sumire does not convert Markdown to legacy HTML or split long answers. Sumire includes link targets, nested blocks in expandable quotes, and the inline text of pull quotes in message and reply context. Structured rich mentions can address the bot, but mentions in inline code or preformatted blocks do not. If the bot has no username, rich mentions by user ID and replies to the bot still work. Reply-status comparisons use the same projection of Telegram’s returned and replied blocks.

After an authorized deployment, use an allowed Telegram test chat with the bot model configured and `update_progress` enabled to verify text delivery:

1. Send one ordinary text question that needs multiple steps. Check that the bot sends `處理中…` and updates that message with progress.
2. Check that the same message becomes the final answer without an additional answer or a remaining abort button.
3. Reply to the final answer with a short follow-up. Check that it uses the context of that answer.

Automated tests verify progress payloads and message IDs, not live client layout, timing, or rate limits.

Except for bounded private authentication and lifecycle notices and the Telegram-only `/t` and `/bash` replies described above, outgoing text messages and edits use the same delivery policy, including AI answers, other commands, and progress updates. Messages over **1000 characters** must be published to Morsel in full; Telegram receives only a short notice and the share URL. Exactly 1000 characters can be sent directly. Length is counted as Unicode code points after control-character cleanup and newline normalization, before native Markdown rendering; whitespace and Markdown syntax count toward the limit.

Store `MORSEL_API_KEY` on **Secrets & variables** and apply it to enable publication. If the key is missing, publishing fails, or the returned link cannot fit, Telegram receives only a short failure notice with the sanitized, bounded failure reason. The original long message is never sent inline, split into chunks, or recorded as successfully delivered. The policy applies regardless of the optional rich-tool mode, and legacy thresholds cannot raise the 1000-character cap. Successful Morsel links retain reply-tree checkpoint mapping; `/reset` invalidates pending delivery so stale links do not replace the cancelled status. A full progress snapshot above 1,000 characters is available only through its Morsel link, not inline or in chunks; if publication fails, Telegram shows the failure notice rather than a partial step list.

## Logging

Set `LOGFIRE_TOKEN` to send application telemetry to Pydantic Logfire under the `sumire` service. Without it, application logs still use stderr. The separate `SENTRY_DSN` setting can send selected errors to a Sentry-compatible project. The logger keeps fixed event identifiers and allowlisted typed metadata; it does not serialize arbitrary error, request, or response objects. Application summaries are single-line and bounded. Complete HTTP(S) URLs, Telegram bot tokens, bearer values, and named secrets are redacted. Raw error messages, stacks, request payloads, reply text, image bytes, Telegram file IDs, and instruction bodies are excluded. In particular, a failed Telegram edit cannot export its original Markdown payload.

### Sentry-compatible error reporting

Set the optional `SENTRY_DSN` in the ignored root `.env` (Compose already passes it to the bot), or configure the `SENTRY_DSN` GitHub Actions secret for the deploy workflow. Use the DSN from a dedicated bot project and prefer an approved HTTPS endpoint reachable from the bot container. The DSN alone is sufficient; do not supply an API token or store the DSN in the WebUI. Recreate the container to apply changes. A blank or invalid DSN disables this export without disabling Logfire.

Only these error log events are exported:

- Application lifecycle: `application.failed`, `application.cleanup.failed`, `application.shutdown.failed`
- Durable sessions: `pi.session.initialization_failed`, `pi.session.cleanup_failed`
- Telegram: `telegram.api.failed`, `telegram.request.failed`, `telegram.transport.failed`, `telegram.update.failed`

The fixed event name is the message and grouping key. An approved network error code and an HTTP response status can be included when available. No raw error text, stacks, request data, chat or session IDs, attachments, general logs, or traces are sent. Sentry does not install automatic error or signal handlers, and Logfire retains its existing logs, spans, and process policy. Sentry requests have a two-second timeout, do not follow redirects, and are not required for bot health. On shutdown, the application closes both exporters after cleanup. Sentry configuration, transport, and shutdown failures use bounded, stderr-only `telemetry.sentry.*` diagnostics.

To verify after an authorized rollout, use an isolated instance and an approved test project. Start the released image with only its test `SENTRY_DSN` and without `BOT_ADMIN_ID`; the bot must exit with code 1, and the test project must display an `application.failed` event without exception text. With the test DSN already supplied securely in the shell environment, an isolated run is `docker run --rm --env SENTRY_DSN sumire:local`. Do not inject faults in the production container. Confirm that production is healthy and that Logfire still receives its normal telemetry. To stop the new export, remove `SENTRY_DSN` and recreate the bot while keeping `LOGFIRE_TOKEN` and its data volumes unchanged.

### Log redaction

The SDK's default scrubber stays enabled. Only exact, reviewed application keys are exempt after deterministic projection. This keeps normal session IDs and safe policy words from causing whole-record scrubbing. Do not add broad safe prefixes or globally disable scrubbing. Startup `pi.instructions.loaded` records only the instruction SHA-256, character count, and bounded tool metadata; it does not export the assembled prompt. Model/tool lifecycle events are owned by the durable session observation path so resumed work does not depend on a foreground prompt subscription.

Custom spans omit raw URLs, fetched text, prompts, and Morsel share links. HTTP and undici auto-instrumentation stay disabled because Telegram embeds credentials in API paths. Polling failures use the redacting logger instead of grammY's raw console output.

See [Trace a request](../../TROUBLESHOOTING.md#trace-a-request) and [Telegram polling failures](../../TROUBLESHOOTING.md#telegram-polling-failures) for diagnosis.

### Export health and process lifecycle

Telemetry is optional. SDK faults must not stop or repeat model work or transport side effects. OpenTelemetry warnings and errors use a separate, bounded stderr-only diagnostic path with fixed identifiers and safe error metadata. It never exports diagnostics recursively or prints raw exporter arguments.

The application owns startup failure reporting, resource cleanup, and final logger shutdown. Failures are recorded before the configured logger closes, cleanup attempts all named resources, and cleanup errors do not replace the original startup failure. Sumire disables Logfire's process hooks with `advanced.processHooks: false`. Its own exception and rejection handlers report safe error metadata and attempt a bounded flush. On SIGTERM, Sumire drains application work before shutting down telemetry. The application reports unhandled rejections and continues running. Uncaught exceptions retain Node's fatal behavior: Node-owned fatal stderr output is outside the application logger's redaction boundary and must have restricted access. New automatic instrumentation or process handlers require the same privacy review and real-SDK regression tests.

### Local verification

Keep the bot's OpenTelemetry API and the test trace SDK on the versions used by Logfire Node. Logfire Node 0.26.3 uses API 1.9.1 and trace SDK 2.12.1. A second API version can block global tracer or diagnostic registration. A second SDK major version can break exporter and processor tests.

These logging results predate the session-routing change and are not its release gates.

On 2026-11-11, clean installation and all five root gates passed with Node.js 26.11.1 and npm 11.20.0: `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm test` (3,783 tests across 217 files, including 2,020 bot tests), and `npm run build`. Coverage includes real offline SDK records, isolated process hooks, asynchronous failing exporters, real native outbox acknowledgement and shutdown races, factory cleanup fault injection, and the existing bot/transport regression suites. The browser smoke-verification fields remain compatible. No live model, image generation, Telegram, or Logfire operation is needed for these tests.

### Operator verification and historical data

This change does not deploy or prove actual Logfire receipt, retention, sampling, or alert behavior. After authorized rollout, the deployment operator must check the typed fields, one successful and one controlled invalid-input outcome, and one harmless photo-description request in an approved test chat. Confirm actual Logfire receipt and a healthy service without generating images or injecting production network faults.

The Logfire administrator must restrict access to historical telemetry and assess whether older records contain real credentials or reply content. Apply the account's retention/deletion policy and revoke/replace any exposed credentials if exposure is confirmed. Do not copy historical secrets or conversation payloads into source, test snapshots, issues, or PRs. Keep the previous image and state volumes for rollback; if an older image restores unsafe export paths, disable Logfire export under operator control until a privacy-safe release is restored. Never reset chats or delete durable state to repair logging.

## Telegram attachment download retries

The [shared download helper](src/telegram/files.ts) can repeat the file transfer within its original deadline. This is not a retry of model work, transcription, conversion, or a Telegram send. A retry can increase transferred bytes; it does not relax file-size limits.

A caller abort signal stops the retry wait and download. Ordinary message `/cancel` and `/reset` retain their existing behavior: they invalidate input and suppress late errors/results rather than immediately aborting active attachment transport. Invalidated input cannot reach Pi, and main submission order is preserved. Article and group reply conversations use the independent routing described above.

### Rollout and verification

The deployment operator must obtain deployment authorization, retain the previous container image, and use the existing Compose rollout procedure after required checks pass. The retry feature itself needs no migration. For upgrades across [admin schema v6](../../docs/webui.md#upgrade-to-admin-schema-v6), drain work before stopping and retain a matching pre-upgrade snapshot with the previous image. Use the [rollback procedure](../../docs/webui.md#failed-upgrade-or-rollback) if the retry causes a regression; do not use `/reset` or `docker compose down -v` for rollback.

In an approved test group, reply to a harmless photo with a request to describe it. Verify one image in the Pi input, one response, and a healthy service. Do not request image generation, inject network faults into a production group, or replay an earlier generation request. Record the deployment date and check result in this section without tokens, file IDs, download URLs, image bytes, or conversation payloads.

Initial download-retry verification on 2026-11-11 passed 247 tests across six focused files. The recovery tests failed against the original helper before implementation. Historical complete checks, including download telemetry, are recorded in the Logging section's Local verification results; they predate session routing.

Live verification is pending and is not part of this pull request. Automated tests establish recovery, attempt bounds, deadlines, cleanup, cancellation, and submission behavior; they do not establish live Telegram connectivity or the source of a historical TLS reset. Do not report production recovery until the live check passes.

## Image generation

Use `generate_image` for a new image from text or `edit_image` to change or combine existing images. Each call delivers one result to the originating Telegram chat. Pi selects the tool from natural language. For example, send a photo with a caption or reply to a photo with “把背景換成海邊”. In groups, address the bot as usual.

**Experimental:** The [image client](../../packages/imagegen/README.md) uses internal ChatGPT endpoints, not the public OpenAI Images API. Account entitlement and live delivery require controlled verification; offline tests do not establish access.

### Setup and permissions

Use the existing WebUI:

1. Sign in to Pi's `openai-codex` provider in **Providers & models**.
2. In **Tool permissions**, approve each operation separately. Both are off on first registration and consume account quota. Permissions apply to every approved, unpaused chat.
   - `generate_image`: text-only generation. This permission does not authorize image uploads.
   - `edit_image`: uploads selected Telegram images to ChatGPT, even if the chat model uses a different provider. Enable this only if that transfer is acceptable. It does not require `generate_image`.
3. Review, save, and check that the policy was applied.

Only the model can call `edit_image` directly. Text generation also supports Codemode. Both tools require compatible Codex OAuth.

The **Capability configured** or **Capability unavailable** status describes provider requirements separately from permissions. The status uses Pi's non-secret credential metadata, including after a restart; it does not resolve or refresh tokens, make an image request, or prove account entitlement. Older backends without capability metadata show policy information only. Session-start `Pi chat tool access` records also include imagegen availability, effective permission, installation, and a fixed diagnostic reason. These records contain no credentials, account identifiers, image bytes, or prompts.

The separate `openai` OAuth flow, an OpenAI API key, and a login held only by Codex CLI do not enable this feature. Credentials stay in Pi's existing store; no new secret file, environment option, or CLI-auth import is added. The text model can use another authorized provider. Missing auth never selects another bot model.

### Editing images

`edit_image` takes a prompt and 1–5 ordered references. It requires a single active Telegram request. It does not select images from unrelated turns or branches.

- For an attached or replied image, use `{"input_image":1}`. If both are present, the attachment is 1 and the replied image is 2. This uses bytes already downloaded for the current request, not the attachment index.
- For an older image, use `{"message_id":123}`. This also requires `read_chat_attachment` and an [indexed image](../../docs/chat-attachments.md) in the same chat and topic or thread. Enable `search_chat_attachments` for discovery. No workspace file, host path, URL, or channel lookup is accepted.
- Use static PNG, JPEG, or WebP images. Each Telegram image is limited to 8,000,000 bytes; the combined limit is 32 MiB. If any reference fails, the client sends neither a partial edit nor a text-only replacement.

Neither operation retries a cancelled, timed-out, or interrupted request automatically. The remote service may continue work or consume quota. Masks, batches, and transparent output are not supported.

### Delivery and storage

The image client bounds prompt length, streamed JSON, decoded image bytes, dimensions, time, and cancellation; see [the package contract](../../packages/imagegen/README.md). The request body contains the prompt, fixed image options and, for edits only, the selected image bytes as inline data URLs. Arbitrary provider headers and Codex identity headers are not copied.

Validated original bytes are saved privately under each chat's `durable/images/` directory in the existing state volume. Host-generated filenames prevent model-selected file uploads. Files use private permissions and atomic publication; a trusted durable receipt, not assistant text or historical tool image blocks, selects what is sent. Delivery and recovery check the permission for the tool that created each receipt. Earlier receipts require `generate_image`. Direct and nested Codemode generation use the same receipt path, even when a script discards its return value.

PNG/JPEG images within Telegram's photo constraints are uploaded as photos: at most 10 MB, width plus height at most 10,000, and aspect ratio at most 20. Other accepted originals, including WebP, are sent as documents. The 32 MiB image bound stays below the cloud Bot API's 50 MB document bound. No remote URL is passed to Telegram. Photo delivery can apply Telegram compression; document uploads preserve original bytes. Explanatory text keeps the existing text/Morsel policy; image bytes are not published to Morsel.

Normal delivery and startup recovery share the same transport. Generated images are uploaded directly to the originating chat before explanatory text is sent or published to Morsel. Slow or failed text publication does not withhold the images. Each confirmed image/text message is recorded before the next component, and every component is mapped to its reply checkpoint. The response is acknowledged only after all required components succeed. Recovery skips confirmed components and never generates again to retry an upload. Pending originals survive shutdown; acknowledgement removes unused originals and retains a bounded delivery history. Reset removes that chat's durable files.

Telegram delivery is at least once. A crash or lost upload response after Telegram accepts a message but before its local receipt commits can cause a duplicate. There is no immediate photo-to-document fallback after an ambiguous upload. A crash before the image receipt commits can lose a generated image; the unsafe tool is still not replayed automatically. Missing or changed files fail delivery rather than uploading another file.

### Verification and rollback

Run workspace tests and all root checks before rollout. With account-owner permission, use a controlled Codex login and test Telegram chat for one generation request. If uploads are authorized, reply to a non-sensitive test image with an edit request. Verify delivery and reply-tree behavior. On an isolated installation, disable each tool and verify it is unavailable in every chat. Stop after one clear entitlement or endpoint failure. Do not record tokens, account identifiers, prompts containing secrets, image bytes, or raw upstream errors in verification notes.

The production Dockerfile has an offline import check as the non-root runtime user. A successful host build is not proof of the container check or live account access.

Before rollout, drain work and replies, then stop the bot and back up the admin database, per-chat durable databases, and pending originals as one consistent snapshot. Disable `generate_image` and `edit_image` to stop both operations. Prefer a fixed release that drains pending media. Do not assume an older binary can safely acknowledge media-bearing outbox records: drain work first or restore the consistent pre-rollout snapshot when reverting. Keep the state volume and never use `docker compose down -v`.

## Channel image input (`read_image`)

Enabled by default. Enter the **channel chat ID** (a negative Telegram ID, typically starting with `-100`) in **Chats**, review the approval, save, and check application. Only approved, unpaused channels can supply new images. Obtain the ID through a trusted Telegram update inspection or a channel ID lookup; `/id` reports chat IDs only in existing user/group conversations. The bot must be an administrator of the channel to receive new `channel_post` updates and access its images; it does **not** need permission to publish posts. Grant only the minimum channel permissions Telegram requires. Do not put the bot token in a post or the repository.

The bot subscribes to `message`, `callback_query`, and `channel_post` by default. A channel post is accepted **only** when its channel `chat.id` is approved and not paused in the applied database policy, regardless of `from.id`, `sender_chat`, caption, or private-user approval. Accepted new `photo` or image `document` posts are indexed without downloading media, invoking Pi, or sending a channel message. Non-image posts, edited posts, and unauthorized channels are ignored; album items are indexed separately. Channel commands and captions do not run the agent. Ordinary private/group messages and `/cancel`/`/reset` keep their existing behavior.

When an allowed user or group asks about channel images, Pi can call `read_image` without arguments to list up to 10 recent indexed channel/message IDs and bounded captions, then call with `channel_chat_id` and `message_id` to download one image into the Pi tool result. Responses go only to the requesting private/group chat through the existing delivery path; **no output is ever posted to the source channel**. When `read_image` is allowed, **every active private or group chat** can read indexed images from **any** approved, unpaused source channel. Do not allowlist a public group or a private channel unless this cross-chat access is intended. The tool does not authorize by a sender ID on channel posts.

Only posts received while enabled are indexed; Telegram does not offer a general API for fetching historic channel messages, and pending updates expire after at most 24 hours. Metadata (including truncated captions and Telegram file IDs, **not image bytes**) persists under `.telegramagent/sessions/channel-images/` with file permissions limited to the bot user, at most 100 posts and 256 KB per channel. Old entries are evicted by message order when either bound is reached, so fewer than 100 may remain. A missing, expired, or oversized file returns a tool error rather than an invented image. A fixed 8,000,000-byte limit bounds both declared and streamed image bytes; downloads time out after 60 seconds and tool cancellation aborts the fetch. The image and caption are untrusted input; host tools outside the coding sandbox can have the bot process's privileges. Tool use incurs model and download costs only on user turns; it does not run for every post. Do not treat the channel as a tool sandbox.

To revoke channel image access, revoke the channel ID in **Chats** and apply the policy. Existing indexed metadata is retained in the state volume but cannot be read through `read_image` after removing that channel ID. Do not delete the state volume to roll back; restore the previous image with its matching pre-upgrade backup. Validate with `npm test --workspace @narumitw/sumire` and, after deployment, post a **new** image to an allowlisted test channel, ask the bot in a permitted private/group chat to read it, and verify a non-image post and an unauthorized channel cause no tool use or download. This PR relies on automated tests instead of a live test channel; real Telegram channel delivery, permissions, and retention remain unverified deployment risks.

## Document input

Public Office, OpenDocument, RTF, EPUB, and CSV URLs can also be loaded through `read_url_content` using the URL content package's `anydoc` loader. URL documents and Telegram attachments share the isolated child-process conversion runner; their admission limits remain separate. Native conversion is local and hosted OCR is disabled.

Document input is enabled by default. Current and replied Word, PowerPoint, Excel, OpenDocument, RTF, EPUB, CSV, and text-based PDF attachments are downloaded with byte and time bounds, then converted in a killable child process. Raw bytes remain in memory and are not persisted. Converted Markdown is truncated to one aggregate prompt budget and delimited as untrusted reference material. Scanned PDFs that require OCR, encrypted or malformed documents, timeouts, and resource-limit failures return direct Traditional Chinese errors without invoking Pi.

A fixed two-slot limit bounds the entire download-and-convert operation across all chats and both current/replied attachments. A shared slot is acquired before Telegram `getFile` or download starts and retained until conversion settles, including child-process close after errors or timeouts. Waiting jobs retain only attachment metadata and a lazy loader, not downloaded bytes. With the defaults, at most two 20,000,000-byte document inputs are admitted (40,000,000 input bytes); download/IPC copies, native conversion memory, images, and runtime overhead are additional, so this is not a total process-memory cap. Download and conversion failures release their slot for queued work.

`/cancel` invalidates pending input in that chat before invoking Pi's native cancellation. Queued document loaders are skipped, late results/errors do not reach Pi or produce stale replies, and new messages can proceed. Downloads or native conversions already in flight retain their slot and drain to completion or their existing timeout; cancellation does not claim to terminate these operations immediately.

Replying to a document while mentioning the bot uses the bounded media-input pipeline, including direct failures, cancellation, and reply-tree restoration. In private chats, send the question directly; in groups, mention the bot or reply to its message.

The production image currently qualifies the AnyDoc native adapter on Linux x86_64 glibc. Other architectures are not release-qualified even if upstream optional packages exist. If the native adapter is unavailable, startup fails with an installation error; use a supported deployment platform.

## Local audio transcription

The production image uses Transformers.js 4.3.2 with native `onnxruntime-node`
for local CPU transcription. It does not install `openai-whisper` or PyTorch and
does not call a hosted audio API. Python remains for
`yt-dlp[default,deno]==2026.8.19`, including matching EJS scripts and Deno for
YouTube challenges; FFmpeg remains installed. Keep npm optional dependencies
for bundled ONNX and `sharp` binaries. The production native target is Linux
x86_64 with glibc and Node.js 26; other platforms are not release-qualified.

YouTube tries captions first. URL audio fallback and Telegram voice/audio share
one process-local admission slot and one lazily started, persistent Node.js
inference child. The child keeps native work outside the bot event loop and
reuses the selected model for warm requests. Admission precedes download, so
queued Telegram work retains a lazy loader rather than an audio buffer.
Instagram Reels use the same backend. URL validation and source routing are
unchanged.

The default is multilingual `Xenova/whisper-tiny`, revision
`5332fcc35e32a33b86612b9a57a89be7906102b1`, CPU `q8`, with two inference threads.
Transformers.js 4.3.2 otherwise defaults to English; the backend derives the
language token from model logits and uses `task: "transcribe"`, not warning-text
parsing or forced English. Model, tokenizer, and feature extractor files use the
same revision. The backend constructs Whisper components directly because the
4.3.2 factory's file discovery ignores revision options. Tokenizer JSON uses a
bounded, atomic cache write; a populated pinned cache needs no remote discovery.
Long audio uses 30-second chunks with a 5-second stride, not disk-streamed or
resumable inference. In the library,
`model: "tiny"` remains the default alias; overrides use full Hugging Face Hub
IDs. The default revision is not applied to other models. `whisperPath` is
removed; `commandRunner` remains for yt-dlp, not an ASR CLI.

First transcription needs network access to download model files into
`/app/.cache/transformers` under `XDG_CACHE_HOME`. Compose persists this path in
`transformers-cache`, owned by the non-root app user. Imports and caption-only
requests do not load weights. Keep the old `whisper-cache` declaration and mount
for matching-image rollback; its Python weights cannot be reused as ONNX files.
No runtime variable or backend switch is added. Local development needs the npm
native dependencies, FFmpeg, and the pinned yt-dlp extras, not a Whisper CLI.

Telegram downloads enforce 20,000,000 bytes while streaming. Both reported
metadata and actual decoded samples enforce 600 seconds; over-limit audio fails
instead of being silently truncated. FFmpeg decodes local input to bounded mono
16 kHz float32 PCM. Admission wait, download, decode, model loading, and inference
share one 180-second Telegram audio input deadline. The budget starts before
waiting for the shared slot; no stage restarts it. A queued timeout skips the
download. Transcript text stays limited to
12,000 characters with explicit truncation and is supplied to Pi as untrusted
reference data. Unsupported media and backend failures produce direct errors,
not invented transcripts. Audio remains enabled by default.

`/cancel`, `/reset`, timeout, and shutdown stop active audio, not only late
replies. Queued cancellation skips download. Active cancellation stops FFmpeg
and kills the inference child, with forced termination when needed. Temporary
files and the shared slot are retained until child processes close; the next
request starts inference lazily. Shutdown closes audio resources. Standalone
CLI processes have separate admission slots and dispose of their own children.

URL media limits remain 3,600 seconds and 100 MiB. Metadata and download share
the upstream 300-second budget; decode, model loading, and inference share at
most 3,000 seconds. The 3,600-second total URL deadline includes admission and
can expire sooner; a stage transition never restarts a budget. Output remains
12,000 characters. This is not a long-job system or SRT/VTT delivery feature.
It does not guarantee completion of the original long video or better latency
or memory use.

### Audio benchmark record

Local measurements on 2026-11-17 used Apple M4, Node.js 26.11.1,
Transformers.js 4.3.2, ONNX Runtime 1.30.0, and the pinned CPU q8 model with
2/1 intra/inter-operation threads. Test-only Japanese speech was generated with
macOS `say -v Kyoko -r 150`, then decoded through the production backend.
No recording or model binary is committed. Values below are single runs, not
latency guarantees or comparisons with Python Whisper.

| Measurement | Short Japanese clip | Long Japanese clip |
| --- | --- | --- |
| Actual decoded duration | 11.673 s | 54.154 s |
| Empty-cache total / model load / inference | 15.527 / 14.675 / 0.777 s | 16.487 / 14.365 / 2.067 s |
| New process with populated cache: total / model load | 0.979 / 0.207 s | Uses the same model cache |
| In-process warm total / inference | 0.675 / 0.650 s | 1.945 / 1.916 s |
| Model assets cached after a cold run | 43,622,127 bytes | Same assets |
| Sampled peak RSS, parent plus descendants | 1.50 GB cold | 1.56 GB cold |
| Normalized reference-text CER | 10.9% | 40.5% |
| Reference phrases on both sides of 30 s | Not applicable | Tokyo before, Osaka after |

RSS was sampled every 50 ms. The inference child's OS-reported high-water mark
for a complete short/warm/long run was 1,439,136 KiB; this excludes the parent.
CER uses Unicode NFKC normalization and removes punctuation/spacing before
character edit distance. Reference data for repeat measurements:

```text
Short: こんにちは。今日は東京の天気について話します。朝は晴れていましたが、午後から雨が降りました。明日は電車で京都に行きます。
Long: こんにちは。今日は東京の天気について話します。朝は晴れていましたが、午後から雨が降りました。駅の前には新しい図書館ができました。学生たちはそこで本を読んだり、勉強したりしています。私は毎朝、温かいお茶を飲んでから仕事を始めます。昼休みには近くの公園を散歩して、季節の花を楽しみます。今週の会議では、来月の計画についてみんなで相談しました。週末は家族と一緒に旅行に行く予定です。明日は電車で京都に行きます。古いお寺を見て、川の近くを歩きたいと思います。最後に大阪のお店で、おいしい料理を食べます。これで今日のお話を終わります。
```

The long sample contains omitted middle sentences. Inspection confirmed all
three input windows (0–30, 20–50, and 40–54.154 s) reached generation; the second
window ended after 23 tokens, below its 448-token limit. This is a tiny-q8
recognition/early-EOS limitation, not proof of complete transcription. A separate
42.950-second repeated-speech probe had 63.8% CER; model output and upstream
chunk merging can collapse repetitions. Do not present this backend as reliable
complete subtitles without independent quality review.

Real decode and inference cancellation returned the original abort reason,
left no child processes or request PCM directories, and allowed a successful
next job. Measured cancellation runs took 18/136 ms in total; forced-termination
and preparation/shutdown cases also have offline regression tests.

The Linux x86_64 production image also completed the short Japanese fixture as
UID 999, Node.js 26.13.1, with networking disabled and a read-only populated cache
(3.020 s under emulation, not a target-host performance result). Offline image
checks verify cache write access, caption-only operation, native imports,
yt-dlp/EJS/Deno/FFmpeg, and absence of openai-whisper/torch.

No Python-backend baseline is available. These results do not establish a speed
or accuracy improvement, production Telegram delivery, live YouTube extraction,
or completion of the original video.

### Audio operator handoff and rollback

Deployment, production model downloads, and live Telegram checks require
separate operator authorization. Before rollout, retain the previous approved
image and all state/cache volumes. After required root checks and an image
build pass, run credential-free disposable image checks as `app` with
`--network=none`, without production state mounts or starting the bot. Verify
FFmpeg, native ONNX and Transformers.js imports, caption-only operation without
weights, and absence of Python ASR packages. Record the image ID and outcomes.

After authorized rollout, verify a Japanese Telegram voice note, a caption-only
URL, audio fallback, `/cancel`, `/reset`, and a subsequent successful audio job.
Inspect safe stage/timing facts only; do not record transcripts, credentials, or
raw conversation content. Production Telegram and the original video remain
unverified until separately checked. Do not infer long-video acceptance from a
short fixture.

If audio regresses, restore the previous approved image with its matching
configuration and state compatibility procedure. Preserve both cache volumes
and durable state; never use `docker compose down -v` or reset chats as rollback.
The retained Python cache is for the old image only. There is no runtime
Python-backend selector and no database migration for this audio change.

## URL content loading

The [`@narumitw/sumire-pi-url-reader`](../../packages/pi-url-reader/README.md) Pi extension registers `read_url_content`. It validates the original target as public HTTP(S), then delegates every automatic load to the local `@narumitw/sumire-url-reader` workspace package. The tool and `/f` article-source loader use the same source selection and fallback; no built-in-first step or host exception is applied. Built-in extraction is available only as an explicit approved override. Automatic results include the source loader and attempt metadata, may contain Markdown, and do not include built-in HTTP status or title fields. Threads post URLs and `/share/<id>` links use bounded metadata extraction so the JavaScript application shell or a dead-link page cannot be mistaken for a post. Share links require matching canonical and Open Graph post URLs; results may contain only the Open Graph excerpt, not the entire post. The package handles richer sources such as transcripts, social posts, PDFs, GitHub files, and browser-rendered pages.

The `read_url_content` tool and the `load-public-url` skill come from `@narumitw/sumire-pi-url-reader`. Database policy controls access to `read_url_content`.

The agent can optionally request one of the bot's approved exact loaders: `built-in`, `httpx`, `curl-cffi`, `playwright`, or `firecrawl`. Omission keeps automatic selection; an explicit selection runs only that loader and reports its failure without switching to another path. `firecrawl` requires `FIRECRAWL_API_KEY`; an HTTP error from that loader is attributed to the Firecrawl API, not the target site. A Threads share link cannot succeed with an unverified generic override. This fixed host allowlist prevents arbitrary registered loaders from being selected through the tool call.

URL loading uses a fixed 15-second built-in/DNS phase limit, a 12,000-character output limit, and a 3,600-second total tool deadline, including validation and all selected-loader attempts. Built-in extraction uses its phase limit only when explicitly selected. The same total deadline applies to `/f` sources. Automatic generic loading tries curl, fast Playwright, HTTP, then network-idle Playwright; each gets the smaller of its cap (15 seconds for fast Playwright, 20 seconds for other local methods) and a fair share of remaining time. Local timeouts continue fallback; total expiry, `/cancel`, and `/reset` stop it. One-shot source cleanup has a separate five-second maximum wait, and never replaces the original load failure.

Both the tool and `/f` enable a final generic Firecrawl fallback (30-second cap) by default after local loaders fail. Missing `FIRECRAWL_API_KEY` or less than one second remaining skip it. Configuring the key allows this fallback to send the URL, including its query, to Firecrawl and may incur charges; provide it only if the operator accepts that external transfer and cost. Explicit `firecrawl` and existing source-specific plans remain unchanged. Reported final targets are checked, but Firecrawl's remote intermediate redirects cannot be inspected locally. URL loading accepts only public HTTP and HTTPS targets. Every path retains its deadlines, cancellation, and bounded output; source-aware loaders also retain their concurrency admission. Unsafe local, private, link-local, and metadata targets are rejected before the selected loader is invoked.

Telegram sends URL-only messages, summary requests, and short follow-ups through the normal Pi conversation path. The agent decides when to call `read_url_content`; the Telegram router does not prefetch URLs or retain pending URL state. For URL-only messages, the system prompt instructs the agent to read the URL in the current message first and not substitute an older or unrelated page. Tool results and follow-up context use Pi Durable's conversation lifecycle.

### Generic article extraction

HTTP, curl, and Playwright select readable outer `main` regions before applying the output limit. If these regions are empty, they select outer `article` regions. Selected regions retain headings and article-local headers, footers, and asides. Navigation and buttons are removed. Multiple regions of the selected type stay in document order. Pages without usable semantic regions retain whole-document conversion. `/f` and `read_url_content` use the same extraction; truly oversized articles still report truncation.

### Article extraction deployment check

The operator owns deployment and the live Telegram check. Run this check only after the required repository checks pass and deployment plus model/publication costs are authorized:

1. From the repository root, deploy with `docker compose up -d --build sumire`.
2. Send `/f https://developers.openai.com/blog/securing-persistent-agents-like-openclaw-at-openai` through an approved Telegram chat.
3. Confirm that the published article covers the source body rather than site navigation. Check URL-loading telemetry for the selected loader, content length, and truncation state.

Local regression tests use mocked transports. They do not verify the production deployment, live model output, Morsel publication, or Telegram delivery. These paths remain unverified until the operator records this check. Do not treat local test success as deployment evidence. If extraction regresses, follow the [matching-image rollback procedure](../../docs/webui.md#failed-upgrade-or-rollback). The extraction change itself needs no transcript rewrite. The source URL with `.md` appended is a temporary workaround for this article.

### URL failure messages

`/f` reports the failed source by its position in the input. It uses the same safe failure facts as `read_url_content` and diagnostic logs. A failure does not submit an incomplete article to Pi or publish it. Ordinary URL tool failures return `isError: true` with structured details; Pi uses those details to answer the user.

Messages distinguish unavailable captions, caption extraction failure, media limits, missing server tools, phase timeouts, overall deadline expiry, source HTTP errors, and unknown failures. Missing caption tracks mean that this request obtained no usable captions, not proof that the author disabled them. A source HTTP 403 means that the source refused this request, not proof that the URL is private. Unknown failures explicitly state that the cause could not be determined.

Audio fallback accepts media up to 3,600 seconds and 100 MiB. Validated numeric metadata can establish a duration rejection before download. Metadata loading and download share a 300-second download budget; all phases remain subject to the bot's 3,600-second total URL deadline. An absent audio file is not evidence of a duration rejection. A total timeout does not imply a Whisper timeout.

For example, when no captions were obtained and metadata confirms a 5,198-second video, `/f` reports both facts: `無法載入第 1 個來源：未取得可用字幕；音訊轉錄備援僅支援 1 小時內的影片，這支影片長 1 小時 26 分 38 秒。請提供逐字稿或較短的來源。`

User messages and URL failure diagnostics exclude raw upstream errors, command stderr, local paths, source URLs, and credentials. Logs retain allowlisted loader IDs, phase codes, elapsed time, numeric facts, and keyed URL fingerprints. Skipped optional fallbacks do not change the displayed reason or next action. Cancellation and reset keep their existing responses. Logfire receives redacted text through a fixed message template, so braces in structured details cannot be interpreted as template fields.

The production image build runs `apps/bot/scripts/check-url-failures.mjs` with networking disabled. This checks caption success, unavailable captions, the installed yt-dlp JSON template against local metadata, confirmed duration rejection, the Telegram message, the Pi error result, FFmpeg availability, native ONNX and Transformers.js imports, and absence of Python ASR packages. It also checks that `yt-dlp-ejs` is installed and runs JavaScript with Deno as the bot user. It does not start the bot, contact Telegram, download model weights, or verify live YouTube extraction.

## Docker

Build and run from the repository root so the Dockerfile can copy `apps/bot/` and `instructions/`:

```bash
docker build -t sumire:local .
docker compose up -d --build
```

See [Troubleshooting Sumire](../../TROUBLESHOOTING.md) to check Docker logs and Logfire traces. To stop the service, run `docker compose down`.

The image includes Git, GitHub CLI (`gh`), OpenSSH client tools (`ssh`, `ssh-keygen`), and CA certificates for HTTPS cloning. The build checks these tools offline as the non-root bot user. Configure GitHub.com authentication through **Secrets & variables → Secrets → Connect GitHub**, using a deployment-owned OAuth App with Device Flow enabled. Its public Client ID is stored through the WebUI, not an environment variable. The verified account is saved only after explicit confirmation; expiring tokens refresh before authorized `bash` execution. Manual `GH_TOKEN` PAT controls remain available, and credential changes take effect after application without restart. See [GitHub CLI setup and trust limits](../../docs/runtime-config.md#github-cli-authentication). The coding VM does not use SSH credentials. Native `just_bash` cannot run `gh` and receives no GitHub credential. QEMU `bash` uses a scoped placeholder; native `bash` and `/bash` receive the actual token. Review all chat approvals before enabling it.

Both Docker images include Lean 4.37.1, elan 4.5.0, and the matching Lake build tool. Use `lean`, `elan`, and `lake` in native host `bash` or QEMU `bash`, not in `just_bash`. The default toolchain works offline. A project that specifies a different version in `lean-toolchain` or needs external packages may require downloads. The build verifies the Linux amd64 and arm64 archives for the target architecture by SHA-256 and checks a Lean example as the bot user. To check a running container:

```sh
docker compose exec -T sumire sh -c 'elan --version && lean --version && lake --version'
```

The image builds the local URL tool and URL content workspace packages, includes the AnyDoc Linux native adapter, and installs Playwright Chromium with its runtime dependencies. Docker Compose mounts the bot's working directory at `/workdir` and persists service state separately. Do not use `docker compose down -v`: it removes named volumes, including bot state. See [native upgrades and rollback](../../docs/gondolin-sandbox.md#native-upgrades-and-rollback) and [QEMU workspace storage](../../docs/gondolin-sandbox.md#boundary-and-lifecycle) before changing images.

The production image bundles checksum-verified libcurl-impersonate v2.4.2 for Linux amd64 and arm64, matching `impers` 0.1.6. Archive downloads accept HTTPS redirects only, use 15-second connection and 10-minute attempt timeouts, resume partial archives across up to three retries, and fail on checksum mismatches or unsupported architectures. `LIBCURL_PATH` points to `/opt/curl-impersonate/libcurl-impersonate.so`; runtime library downloads remain disabled with `IMPER_DOWNLOAD_LIBCURL=0`. An offline build check runs as the bot user and verifies every built-in Chrome fingerprint. When updating `impers`, review its pinned libcurl release and update both archive URLs and SHA-256 digests together. This does not enable Firecrawl fallback or guarantee that every website accepts automated requests.

## Environment configuration

The root [`.env.example`](../../.env.example) lists bot credentials and optional WebUI bootstrap settings. For passkey login, the shared bot policy, provider management, and recovery, see the [administration guide](../../docs/webui.md).

| Variable | Purpose |
| --- | --- |
| `BOT_TOKEN` | Required Telegram bot credential. |
| `BOT_ADMIN_ID` | Administrator user ID for private `/admin` setup, WebUI access, and admin context. |
| `BOT_VM_BACKEND` | `qemu` (local default) or `native` (GitHub Actions deployment default, trusted users only). [Rebuild and review permissions when switching](../../docs/gondolin-sandbox.md#vm-backend). |
| `SUMIRE_ORIGIN` | Public HTTPS origin for the WebUI, scenes and optional Telegram webhook. It also serves [Three.js projects](../../docs/webui.md#threejs-project-publishing). |
| `THREE_PROJECT_MAX_MIB` | [Project capacity](../../docs/webui.md#project-capacity) per source tree and output tree, in MiB. Default: 128. Use the same integer (24–512) for all project services. |
| `ENCRYPTION_KEY` | Host-only 32-byte encryption key as 64 hex characters; back up separately from state. |
| `FIRECRAWL_API_KEY` | One-time legacy import source for the managed Firecrawl fallback and MCP credential. |
| `OTTER_TOKEN` | Credential for the Otter expense skill. |
| `LOGFIRE_TOKEN` | Optional redacted logs and traces in Logfire. |
| `SENTRY_DSN` | Optional bootstrap DSN for selected error events. Does not enable logs or traces in the error tracker. |
| `MORSEL_API_KEY` | One-time legacy import source for the managed Morsel publication credential. |

`BOT_ADMIN_ID` is required and the WebUI is always enabled. It defaults to `http://localhost:17465`; no `SUMIRE_ORIGIN` is required for local access. `ADMIN_HOST` and `ADMIN_PORT` set the backend binding. Set an HTTPS `SUMIRE_ORIGIN` for remote access. The database owns access rules, tools, MCP configuration, and the bot model. The configured `BOT_ADMIN_ID` can request the first passkey setup link with `/admin` in a private chat. Later sign-ins use the passkey. Telegram Web Login and BotFather login credentials are not required.

Send `/allow` without arguments in the private chat, group, or supergroup that needs access. The bot returns a 15-minute approval link without starting a model turn. Only the signed-in administrator can confirm the displayed chat. Localhost links must open in a browser on the Sumire host; remote use requires HTTPS `SUMIRE_ORIGIN`. Approving a paused chat resumes it; the confirmation warns you first. Approval saves access independently of editor drafts and does not change the shared permissions. Check application status before using the bot.

Chat access uses SQLite policy only. In **Chats**, review approved IDs and stage approvals, pauses, resumptions, or revocations. Pausing keeps approval. Saving a revocation removes the approval and pause marker, not conversation history. See [chat access](../../docs/webui.md#manage-chat-access) and **Audit log** for previous changes.

Runtime limits below remain fixed while the database owns authorization and capability selection. Former Bot environment settings remain ignored, including feature flags, limits, working-directory overrides, MCP config-path overrides, and the Morsel URL override. Documents, images, channel images, audio, reply-tree routing, and codemode are enabled by default. Runtime policy and limits are fixed in `apps/bot/src/config/settings.ts`; changing them requires a source change and deployment, not an environment override. The administration database owns active MCP settings after first-start import. Pi and external tools still own their credential discovery and essential system environment.

| Policy | Fixed limit |
| --- | --- |
| Codemode host deadline | 3,660 seconds per script. |
| Telegram documents | 20,000,000 bytes, 50,000 Markdown characters, 30-second conversion, two concurrent inputs. |
| Telegram images | 8,000,000 bytes. |
| Telegram audio | 20,000,000 bytes, 600 seconds reported and decoded duration, 180-second input deadline including admission, 12,000 transcript characters. |
| Reply index | 1,000 records and 1,000,000 bytes per chat. |
| URL loading | 15-second built-in/DNS phase, 3,600-second total deadline, 12,000 output characters; public HTTP(S) only. |

Keep state volumes during upgrades. Revoke channel image access in **Chats** and apply the policy. Existing metadata remains stored but `read_image` checks the current authorization before reading it.

### GitHub mention replies

On **GitHub mentions**, allow the GitHub usernames whose mentions Sumire should answer.
The authenticated `GH_TOKEN` account is the bot identity, not an allowlist entry. When an allowed
author directly mentions that account in an issue/PR body, comment, or submitted review, the
background worker generates a reply and posts it on GitHub. Other authors are ignored. This does
not use Telegram IDs, Telegram chat access, or Telegram tool permissions.

Save and apply the encrypted `GH_TOKEN` with notification-read and comment-write permissions, and
configure the shared bot model and thinking level in **Providers & models**. Empty allowlists disable polling and
replies. Legacy Telegram recipient lists migrate to empty GitHub allowlists under admin schema v5.

Keep `.telegramagent/github/` on persistent storage for per-account checkpoints, dedicated Pi
Durable transcripts, and reply recovery. The channel exposes no shell, file, MCP, or publication
tools. It does not mark notifications read. See [setup, privacy, supported sources, and limits](../../packages/github-notifications/README.md).
No new host environment variables are required. If `bash` is allowed, every active chat can
use the shared GitHub account. Only QEMU uses the Gondolin credential proxy.

### Yahoo session-aware quote details

Yahoo quotes keep the compact symbol/price/change summary and a shared collapsed disclosure.
Explicit provider trading boundaries determine `盤前`, `交易中`, `盤後`, or `已收盤`;
missing or invalid boundaries display `時段未確認`. Closed includes weekends and holidays:
we do not infer a holiday calendar, label a specific closure reason, or predict the next open.
Provider boundaries handle DST and early closes without fixed US trading hours.

Inside the disclosure, each session-aware instrument shows its full name, actual quote timestamp
(with exchange timezone, or UTC when unavailable), percentage baseline, and a separately dated
regular-session snapshot. Premarket/postmarket prices are compared only against a validated
regular close. Their minute candles never populate session-wide open/high/low/volume.
The regular-session OHLCV table is shown separately only when statistics exist; absent fields
say `未提供`, and zero volume is preserved. Daily statistics with a known exchange timezone
must match the regular quote's exchange-local date, or they are omitted rather than carried
forward from a different trading day. Premarket explains that regular trading has not opened.
When extended-hours loading fails, the summary explicitly shows the regular quote as closed,
and the disclosure identifies the unavailable extended session and original quote date.
After extended trading ends, only the regular quote is shown; we do not cache or relabel a
previous extended-session quote as current. Provider time is distinct from the single Taiwan
query-time footer. Other sources retain their existing detail-table format.

## Three.js project files

Each live canvas has private working files shared by its editors. Sumire handles edits to the same canvas one at a time. Unpublished changes survive a restart or `/reset`. For an older project with an empty canvas directory, the creator must [confirm the originals before copying them once](../../docs/webui.md#canvas-working-files).

For live builds, Pi should always use the exact `/threejs/<canvasId>` root from the prompt or the `workspacePath` returned after delivery. For standalone previews, use a directory relative to `/workspace`. Put `index.html`, `src/` and optional `public/` assets directly in the project root. Load textures, GLB/glTF models and buffers from `public/` with relative URLs. The same project can use simple meshes, custom GLSL, animation clips and interactive render loops. Edit the source files and rebuild to change the result. There is no JSON drawing fallback if a build fails.

See [project capacity](../../packages/three-projects/README.md#project-budget) for the separate source and output limits (`THREE_PROJECT_MAX_MIB`, default 128 MiB each).
