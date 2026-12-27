# Sumire

Monorepo for the Sumire Telegram AI bot, its WebUI and shared packages.

## Projects

| Path | Purpose |
| --- | --- |
| [`packages/contracts`](packages/contracts/README.md) | Shared management API data types. |
| [`packages/runtime-config`](packages/runtime-config/README.md) | Encrypted runtime secrets and non-confidential variables, managed in the WebUI. |
| [`packages/policy`](packages/policy/README.md) | Shared policy schemas and authorization rules. |
| [`apps/web`](docs/webui.md) | Passkey-authenticated Radix administration frontend, served by the bot. |
| [`apps/bot`](apps/bot/README.md) | Primary TypeScript bot built on Pi Durable and used by CI/CD. |
| [`apps/agent-worker`](docs/workerd.md) | Isolated workerd proof of concept for Pi Durable chat sessions. Not part of the bot deployment. |
| [`packages/login`](packages/login/README.md) | Pi OAuth login client and extension. |
| [`packages/imagegen`](packages/imagegen/README.md) | Experimental Codex image generation and editing client with bot-owned Telegram delivery. |
| [`packages/progress`](packages/progress/README.md) | Pi package for branch-aware structured progress state. |
| [`packages/pi-gondolin`](packages/pi-gondolin/README.md) | Optional Pi coding tools and guest resources for the QEMU backend. |
| [`packages/pi-polymarket`](packages/pi-polymarket/README.md) | Pi tools for official Polymarket client queries and host-authorized trading. Requires Node.js 26.15.1 or newer. |
| [`packages/pi-threejs`](packages/pi-threejs/README.md) | Private Pi Durable tool factories and the `create-threejs-project` skill. |
| [`packages/three-projects`](packages/three-projects/README.md) | Isolated Three.js builds, render checks and project display. |
| [`packages/url-reader`](packages/url-reader/README.md) | Source-aware URL reading library and CLI. |
| [`packages/cheerio-domutils`](packages/cheerio-domutils) | Private adapter for Cheerio selectors with domutils 4. |
| [`packages/pi-url-reader`](packages/pi-url-reader/README.md) | Pi URL-reading tool and bundled skill, backed by `url-reader`. |

Bot-owned shared runtime resources stay at the repository root:

- `mcp.json`: the default MCP configuration for Compose (Chrome DevTools and Firecrawl). Compose uses Playwright's Chromium with the official non-root seccomp profile. See [MCP setup and deployment limits](apps/bot/README.md#mcp-servers).
- `instructions/APPEND_SYSTEM.md`: bot instructions appended to Pi's default system prompt.
- `instructions/SOUL.md`: bot persona and runtime context inserted into the template.
- `skills/`: Bot-owned Agent Skills; package-specific Pi skills live in their owning package's `skills/` directory.
- `.events` and `.telegramagent`: ignored runtime state.
- `.env`: ignored credentials and startup settings. Copy it from `.env.example`; keep bot credentials and the administrator ID in bootstrap settings. See [WebUI setup](docs/webui.md#enable-passkey-login) and [sandbox backend setup](docs/gondolin-sandbox.md#vm-backend).

## TypeScript bot

**Upgrading an existing installation?** Follow the [admin schema v6 upgrade and recovery procedure](docs/webui.md#upgrade-to-admin-schema-v6) before starting the new image. Drain work and replies first. The migration invalidates pending work under the old policy and can pause approved chats.

Run the primary TypeScript bot with Docker Compose from the repository root:

```bash
cp .env.example .env
docker compose up -d --build
```

See [Troubleshooting Sumire](TROUBLESHOOTING.md) to check Docker logs and Logfire traces. To stop the service, run `docker compose down`.

### Error tracking

The bot keeps Logfire logs and traces when `LOGFIRE_TOKEN` is configured. Set `SENTRY_DSN` separately to send selected errors to Rustrak or another Sentry-compatible project. See [Sentry-compatible error reporting](apps/bot/README.md#sentry-compatible-error-reporting).

### Coding sandbox

Local runs and Compose default to `qemu` for `read`, `write`, `edit`, and `bash`, including calls through CodeMode. GitHub Actions deployment defaults to `native` for **trusted chats only**, without QEMU or guest images. Set the repository variable `BOT_VM_BACKEND=qemu` to keep VM isolation. Native runs without VM isolation.

On native, `read`, `write`, `edit`, and offline `just_bash` use the chat’s persistent `/workspace` and read-only enabled skills under `/skills/<name>`. For approved live requests, these tools and QEMU coding tools also mount the selected canvas at `/threejs/<canvasId>/`. **The separate `bash` permission runs commands on the bot host, outside those restrictions, with access to all canvas directories.** Unless you disable or pause Telegram `/bash`, granting `bash` also lets anyone in an active chat run host commands directly. [Review permissions and upgrade or roll back safely](docs/gondolin-sandbox.md#vm-backend).

### WebUI

See [WebUI setup, passkey login, permissions, and recovery](docs/webui.md). The backend defaults to loopback port `17465`, selected after checking `listenr`. Use `docker compose up -d --build`, then send `/admin` to get the local passkey setup URL. For remote access, set `SUMIRE_ORIGIN` and use an existing HTTPS reverse proxy. By default, `compose.yaml` publishes only loopback port `17465`, not port 443.

Telegram uses **Polling** by default, even with `SUMIRE_ORIGIN` set. To use a public HTTPS endpoint, open [**Telegram**](docs/webui.md#telegram-update-delivery), select **Webhook**, and choose **Apply mode**. You can switch back without restarting Sumire.

Set the bot model and thinking level once in **Providers & models**. Review **Tool permissions** (including MCP servers) and **Skills** before approving access. All approved, unpaused Telegram chats use these settings. Sessions, histories, workspaces, and MCP connections stay separate. The bot does not choose a model from credentials or old sessions.

Use **Chats** to approve, pause, resume, or revoke access by Telegram ID. In [**Slash commands**](docs/webui.md#slash-commands), select or pause Telegram commands for all chats. If enabled, send `/allow` in a private chat or group to request access. The administrator opens the returned link, signs in with a Passkey, and explicitly approves the displayed chat. Confirming a paused chat resumes it. Localhost links must open on the Sumire host. The database controls chat access; environment allowlists do not grant access.

All new 3D works, including simple shapes, use [Three.js projects](docs/webui.md#threejs-project-publishing). When [Live Canvas](apps/bot/README.md#share-a-3d-scene) is enabled, 3D works are **public by default**, even in private chats. In the original approved group and topic, any identified human can edit and publish by replying to the public canvas message or a confirmed linked reply. [Review existing grants and back up private working files](docs/webui.md#enable-project-publishing) before upgrading.

At `/three/<id>`, Sumire can publish the final version directly or attempt up to two intermediate versions (checkpoints) per request. Each verified version and all bundled assets are public immediately. Checkpoints trigger no extra Telegram notifications. Existing JSON drawings remain viewable but cannot be edited. The canvas uses the same HTTPS `SUMIRE_ORIGIN` as the WebUI. No wildcard DNS or second site is required for live canvases.

For coding agents, see [Issues MCP setup](docs/issues-mcp.md) to read feedback and screenshots, or manage issues with OAuth write access.

### Secrets and variables

Administrators manage service credentials and non-confidential values on **Secrets & variables**. Secrets use AES-256-GCM with the host-only `ENCRYPTION_KEY`; saved values are never returned to the browser. Approved bot capabilities read current stored values after settings application, without a bot restart. See [setup, migration, trust limits, and recovery](docs/runtime-config.md).

### Build cache

```bash
docker compose --progress plain build sumire
```

Keep the same Docker builder to reuse local cache. Do not use `--no-cache` or prune the cache unless you intend a clean build. GitHub Actions layer caching does not preserve cache-mount contents. A fresh runner can still need downloads after dependency inputs change.

Keep the old `whisper-cache` volume for rollback. ONNX cannot reuse its Python weights. See [local audio operation and verification](apps/bot/README.md#local-audio-transcription) for first-use downloads, native platform requirements, and rollout checks.

Run `npm run smoke --workspace apps/agent-worker` after `npm ci` to test a separate Node.js and workerd deployment with synthetic chats. See the [workerd experiment and migration plan](docs/workerd.md) for prerequisites and limits.

See the [TypeScript app README](apps/bot/README.md) for local development, configuration, and behavior. Before upgrading existing durable conversations, read the [native Pi Durable upgrade and recovery procedure](docs/pi-durable-native-upgrade.md).

The [former implementation plans](https://github.com/narumiruna/sumire/tree/e11673f248fa8f837ccb887ce8d52486bd3f14a0/docs/plans) and their outstanding handoffs remain in Git history. Removing the plans does not confirm acceptance or deployment.

## Node workspaces

Use Node.js 26.15.1 or newer for local commands. CI and release workflows use Node.js 26.x starting at 26.15.1. Docker images use Node.js 26.15.1. Earlier 26.x releases are vulnerable to [CVE-2026-143945](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability).

The root `package.json` manages the `apps/*` and `packages/*` npm workspaces. Use the root `package-lock.json` for all workspaces; CI rejects workspace lockfiles and a root `npm-shrinkwrap.json`. GitHub CI, container publishing, and deployment target `apps/bot`.

The root `biome.json` defines formatting and lint rules for all TypeScript
workspaces. CI rejects `biome.json` and `biome.jsonc` files under `apps/` or
`packages/`. `npm ci` installs the root tools. Install
[prek](https://prek.j178.dev/installation/) and run `prek install` to enable the
pre-commit hooks defined in `prek.toml`.

For an existing Husky checkout, check `git config --local --get core.hooksPath`.
If it is `.husky/_`, run `git config --local --unset core.hooksPath` before
`prek install`.

The [Biome hooks](prek.toml) run repository-wide and use the official hook's isolated environment. Keep the Biome versions in `prek.toml` aligned with the root `package.json`. If a hook changes files, review and stage the intended fixes before retrying the commit.

After Biome, the official
[zizmor hook](https://github.com/zizmorcore/zizmor-pre-commit) checks supported
staged YAML files for security issues in GitHub Actions, Dependabot, and
pre-commit configuration. It uses upstream defaults without automatic fixes.
Run `prek run zizmor --all-files` to check all tracked supported configurations.

Install `ffmpeg` and make sure it is on `PATH` before running `npm test`.
The audio tests use it to decode local samples; they do not download a model.

```bash
npm ci
prek install
npm run build
npm run format
npm run format:check
npm run lint
npm run typecheck
npm test
```

Run `npm run precommit` (or `prek run`) to run the configured hooks manually:
Biome checks the whole repository, while zizmor checks matching staged files.
Use `prek run --all-files` to include all tracked supported files or test a new
or unstaged `prek.toml`.

Review the changes from `npm run update` before you run `npm install`.
The command skips dependencies that need a separate compatibility check:

- Keep `@opentelemetry/api` and `@opentelemetry/sdk-trace` compatible with Logfire.
- Review the exposed actions before updating `@polymarket/client`. Its catalog
  generator uses the TypeScript 6 compiler API through `typescript-compiler`.
- Update Gondolin together with the Docker guest builder and the QEMU integration.
- Update `domutils-upstream` together with the Cheerio adapter and its override.

When updating `impers`, update the checksum-verified
[libcurl-impersonate bundle](apps/bot/README.md#docker) with it.

The root `overrides` keep Cheerio on patched versions of `css-what`, `domutils`,
and `parse5`. The private `domutils` workspace restores the `isTag` export that
Cheerio's selectors still use. Remove the adapter and overrides when Cheerio
supports patched versions directly. Verify with `npm test --workspace packages/url-reader`.

Run `npm audit` and `npm install-scripts ls` after the update.
Keep the `koffi` install script pinned to the reviewed version. The
`ssh2` and `cpu-features` native builds are optional and stay disabled.

Run one workspace with `--workspace`, for example:

```bash
npm test --workspace @narumitw/sumire-url-reader
```

## CI execution

See the [CI workflow](.github/workflows/ci.yml) for the test matrix and required-check gate. Shared packages build once **per runner** to avoid transferring build artifacts between jobs. More runners can reduce wall-clock time at the cost of additional runner-minutes. Compare completed Actions runs before claiming a speedup; a local run is not equivalent to a hosted runner.

Use `npm run test:ci` when changing CI or repository policy. For normal local work, use the [workspace commands](#node-workspaces) and keep their dependency-building hooks enabled.

## GitHub Actions dependencies

All workflows use a generated [Actions lockfile](.github/workflows/actions.lock).
Keep existing full-SHA action references and regenerate the lockfile when workflows
or their action dependencies change. See the [update, verification, and platform
support guide](docs/actions-lockfile.md). CI verifies coverage and provenance;
repository-level enforcement settings still require an administrator.

## Package releases

Sumire has one release version, stored in [`apps/bot/package.json`](apps/bot/package.json).
For changes that should ship, including admin or shared-package changes, run
`npm run changeset` and select only `@narumitw/sumire`. See the [changeset guide](.changeset/README.md).
Other workspaces keep their existing manifest versions for internal dependency
resolution; they are not released separately.

Configure the `PAT_TOKEN` repository secret for the [release workflow](.github/workflows/publish.yml). Sumire releases are Git tags, not npm publications.

### Deployment

The [Deploy workflow](.github/workflows/deploy.yml) runs when a `@narumitw/sumire@*` tag is pushed, for example `@narumitw/sumire@0.17.0`. Pushes to `main` and tags for other workspaces do not trigger deployment. Manual runs remain available through `workflow_dispatch`.

Each tag identifies a repository commit, so Docker Compose builds the bot and
its dependencies from the same revision.

## Security

Never commit `.env`, bot tokens, API keys, cookies, private URLs, or sensitive personal data. Keep `instructions/` free of secrets.

## Historical chat attachments

See [Chat attachment history](docs/chat-attachments.md) for opt-in scoped photo/document search and retrieval.
