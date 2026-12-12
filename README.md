# Sumire

Monorepo for the Sumire Telegram AI bot and shared URL-loading packages.

## Projects

| Path | Purpose |
| --- | --- |
| [`packages/contracts`](packages/contracts/README.md) | Shared management API data types. |
| [`packages/runtime-config`](packages/runtime-config/README.md) | Encrypted runtime secrets and non-confidential variables, managed in the Web UI. |
| [`packages/policy`](packages/policy/README.md) | Shared policy schemas and authorization rules. |
| [`apps/web`](docs/admin-webui.md) | Passkey-authenticated Radix administration frontend, served by the bot. |
| [`apps/bot`](apps/bot/README.md) | Primary TypeScript bot built on Pi Durable and used by CI/CD. |
| [`packages/login`](packages/login/README.md) | Pi OAuth login client and extension. |
| [`packages/imagegen`](packages/imagegen/README.md) | Experimental bounded Codex image generation client with bot-owned Telegram delivery. |
| [`packages/progress`](packages/progress/README.md) | Pi package for branch-aware structured progress state. |
| [`packages/pi-polymarket`](packages/pi-polymarket/README.md) | Pi tools for official Polymarket client queries and host-authorized trading. Requires Node.js 26 or newer. |
| [`packages/url-reader`](packages/url-reader/README.md) | Source-aware URL reading library and CLI. |
| [`packages/pi-url-reader`](packages/pi-url-reader/README.md) | Pi URL-reading tool and bundled skill, backed by `url-reader`. |

Bot-owned shared runtime resources stay at the repository root:

- `mcp.json`: the default MCP configuration for Compose (Chrome DevTools and Firecrawl). Compose uses Playwright's Chromium with the official non-root seccomp profile. See [MCP setup and deployment limits](apps/bot/README.md#mcp-servers).
- `instructions/APPEND_SYSTEM.md`: bot instructions appended to Pi's default system prompt.
- `instructions/SOUL.md`: bot persona and runtime context inserted into the template.
- `skills/`: Bot-owned Agent Skills; package-specific Pi skills live in their owning package's `skills/` directory.
- `.events` and `.telegramagent`: ignored runtime state.
- `.env`: ignored credentials and startup settings; copy it from `.env.example`. Bot credentials and the required administrator ID remain bootstrap settings. The required `BOT_ADMIN_ID` configures the [administration WebUI](docs/admin-webui.md) at `http://localhost:17465`. `ADMIN_ORIGIN` selects an HTTPS origin for remote access; `ADMIN_HOST` and `ADMIN_PORT` change the backend binding. The saved SQLite policy is the only source of chat authorization; new databases deny all chats until approval. The coding sandbox uses [QEMU](docs/gondolin-sandbox.md#vm-backend). Other runtime limits remain fixed.

## TypeScript bot

**Upgrading an existing installation?** Follow the [admin schema v6 upgrade and recovery procedure](docs/admin-webui.md#upgrade-to-admin-schema-v6) before starting the new image. Drain work and replies first. The migration invalidates pending work under the old policy and can pause approved chats.

Run the primary TypeScript bot with Docker Compose from the repository root:

```bash
cp .env.example .env
docker compose up -d --build
docker compose logs -f sumire
docker compose down
```

### Error tracking

The bot keeps Logfire logs and traces when `LOGFIRE_TOKEN` is configured. Set `SENTRY_DSN` separately to send selected errors to Rustrak or another Sentry-compatible project. See [Sentry-compatible error reporting](apps/bot/README.md#sentry-compatible-error-reporting).

### Coding sandbox

Production coding tools, including CodeMode calls, use disposable Gondolin micro-VMs with per-chat workspaces. Docker still hosts the trusted bot and MCP services. See [sandbox boundaries, deployment requirements, compatibility and rollout gates](docs/gondolin-sandbox.md) before upgrading; previous shared host paths are not automatically exposed.

### Administration WebUI

See [WebUI setup, passkey login, permissions, and recovery](docs/admin-webui.md). The backend defaults to loopback port `17465`, selected after checking `listenr`. Use `docker compose up -d --build`, then send `/admin` to get the local passkey setup URL. For remote access, set `ADMIN_ORIGIN` and use an existing HTTPS reverse proxy. By default, `compose.yaml` publishes only loopback port `17465`, not port 443.

Set the bot model and thinking level once in **Providers & models**. Review **Tool permissions** (including MCP servers) and **Skills** before approving access. All approved, unpaused Telegram chats use these settings. Sessions, histories, workspaces, and MCP connections stay separate. The bot does not choose a model from credentials or old sessions.

Use **Chats** to approve, pause, resume, or revoke access by Telegram ID. Alternatively, send `/allow` in a private chat or group to request access. The administrator opens the returned link, signs in with a Passkey, and explicitly approves the displayed chat. Confirming a paused chat resumes it. Localhost links must open on the Sumire host. The database controls chat access; environment allowlists do not grant access.

For opt-in hosting of interactive Three.js projects, see [Three.js project publishing](docs/admin-webui.md#threejs-project-publishing). It uses a separate display domain and does not change the JSON scene viewer.

For coding agents, see [Issues MCP setup](docs/issues-mcp.md) to read feedback and screenshots, or manage issues with OAuth write access.

### Secrets and variables

Administrators manage service credentials and non-confidential values on **Secrets & variables**. Secrets use AES-256-GCM with the host-only `ENCRYPTION_KEY`; saved values are never returned to the browser. Approved bot capabilities read current stored values after settings application, without a bot restart. See [setup, migration, trust limits, and recovery](docs/runtime-config.md).

### Build cache

```bash
docker compose --progress plain build sumire
```

Docker BuildKit caches npm, pip, and apt downloads. Each workspace compiles in its own stage, so bot-only source changes reuse shared package builds, Chromium, and the audio stack. Tests and documentation are excluded from compilation inputs; skills and instructions are copied separately without recompiling TypeScript. Python remains only for pinned `yt-dlp[default,deno]`; the image does not install PyTorch or `openai-whisper`.

Keep the same Docker builder to reuse local cache; avoid `--no-cache` or pruning build cache unless a clean build is intended. Container publishing exports all intermediate layers to GitHub Actions cache (`mode=max`) for reuse on later runs. GitHub Actions cache does not preserve cache-mount contents, so changed dependency inputs may still require downloads on a fresh runner.

Audio uses Transformers.js 4.3.2 in one shared, serial, killable Node.js inference
child for URL fallback and Telegram audio. The default is multilingual
`Xenova/whisper-tiny` at revision
`5332fcc35e32a33b86612b9a57a89be7906102b1`, CPU `q8`, with two inference threads.
The first transcription downloads weights into `/app/.cache/transformers`,
persisted by `transformers-cache`. Imports and caption-only requests need no
weights. Keep the old `whisper-cache` volume for rollback; its Python weights
cannot be reused by ONNX. No runtime variable is added. See
[local audio operation and verification](apps/bot/README.md#local-audio-transcription)
for limits, native platform requirements, and unverified production checks.

See the [TypeScript app README](apps/bot/README.md) for local development, configuration, and behavior. Before upgrading existing durable conversations, read the [native Pi Durable upgrade and recovery procedure](docs/pi-durable-native-upgrade.md).

The [former implementation plans](https://github.com/narumiruna/sumire/tree/e11673f248fa8f837ccb887ce8d52486bd3f14a0/docs/plans) and their outstanding handoffs remain in Git history. Removing the plans does not confirm acceptance or deployment.

## Node workspaces

Use Node.js 26 or newer for local commands. CI, release workflows, and Docker images use Node.js 26.

The root `package.json` manages the `apps/*` and `packages/*` npm workspaces. Use the root `package-lock.json` for all workspaces; CI rejects workspace lockfiles and a root `npm-shrinkwrap.json`. GitHub CI, container publishing, and deployment target `apps/bot`.

The root `biome.json` defines formatting and lint rules for all TypeScript
workspaces. CI rejects `biome.json` and `biome.jsonc` files under `apps/` or
`packages/`. `npm ci` installs the root tools. Install
[prek](https://prek.j178.dev/installation/) and run `prek install` to enable the
pre-commit hooks defined in `prek.toml`.

For an existing Husky checkout, check `git config --local --get core.hooksPath`.
If it is `.husky/_`, run `git config --local --unset core.hooksPath` before
`prek install`.

The hooks preserve the original repository-wide sequence:
`biome migrate --write`, `biome format --write`, then `biome check --write`.
All three steps use the official
[Biome hook repository](https://biomejs.dev/recipes/git-hooks/#pre-commit), which
prek installs in an isolated environment on the first run. The repository has
no migrate hook, so the first step overrides `biome-ci` to run
`biome migrate --write`, with the alias `biome-migrate`. Formatting and checks
use `biome-format` and `biome-check` without command overrides. Keep the Biome
versions in `prek.toml` aligned with the root `package.json`.

All three Biome hooks run even when no staged files match. The run stops if a
hook fails or changes files. Review and stage any fixes, then retry the commit.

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

After `npm run update`, review the version changes before you run `npm install`.
Keep `@opentelemetry/api` and `@opentelemetry/sdk-trace` within the peer ranges
supported by Logfire. The Polymarket catalog generator uses the TypeScript 6
compiler API, and SDK updates require a separate review of the exposed actions.
When updating `impers`, update the checksum-verified
[libcurl-impersonate bundle](apps/bot/README.md#docker) with it.

Run one workspace with `--workspace`, for example:

```bash
npm test --workspace @narumitw/sumire-url-reader
```

## CI execution

CI runs quality checks and four test jobs concurrently: two complementary Vitest
shards for the bot, the web tests, and all `packages/` tests. `fail-fast: false`
lets every shard report its result. The existing `typescript-checks` status is an
aggregate gate: it fails if quality checks or any test job fails, is cancelled,
or is skipped. The separate container check builds `three-build-dependencies`
to verify the Vite and Three.js install, and `runtime-application` to verify
production application imports.

Each runner executes `npm run build:packages` once, building shared packages in
local dependency order without recursively running their `prebuild` hooks. It
ignores directories in `packages/` that do not contain a `package.json` file. It
then runs tests/type checks or application builds with `--ignore-scripts` so
those operations do not build the same dependencies again. This deliberately
builds once **per runner**, not once for the entire workflow; it avoids an
artifact-transfer dependency between otherwise independent jobs. npm download
and Docker layer caches remain enabled. More runners may reduce wall-clock
latency at the cost of additional runner-minutes.

`npm run test:ci` validates the package build plan, workspace/shard coverage,
local hook preservation, the required-check gate, and root-only Biome and npm
lockfile rules. The quality job also runs the generated Polymarket API check
that `pretest` previously supplied.
Existing local `npm test`, `npm run typecheck`, and `npm run build` commands keep
their normal dependency-building hooks. This CI-only change does not alter
product behavior or require a release changeset. Compare completed Actions runs
before claiming a measured speedup; a local sandbox is not the hosted runner.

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

On each push to `main`, the [release workflow](.github/workflows/publish.yml)
uses Changesets to maintain a release pull request or tag an untagged Sumire
version. It uses the `PAT_TOKEN` repository secret for GitHub operations and
does not publish to npm.

### Deployment

The [Deploy workflow](.github/workflows/deploy.yml) runs when a `@narumitw/sumire@*` tag is pushed, for example `@narumitw/sumire@0.17.0`. Pushes to `main` and tags for other workspaces do not trigger deployment. Manual runs remain available through `workflow_dispatch`.

Each tag identifies a repository commit, so Docker Compose builds the bot and
its dependencies from the same revision.

## Security

Never commit `.env`, bot tokens, API keys, cookies, private URLs, or sensitive personal data. Keep `instructions/` free of secrets.

## Historical chat attachments

See [Chat attachment history](docs/chat-attachments.md) for opt-in scoped photo/document search and retrieval.
