# Sumire

Monorepo for the Sumire Telegram AI bot and shared URL-loading packages.

## Projects

| Path | Purpose |
| --- | --- |
| [`packages/contracts`](packages/contracts/README.md) | Shared management API data types. |
| [`packages/runtime-config`](packages/runtime-config/README.md) | Encrypted runtime secrets and non-confidential variables, managed in the WebUI. |
| [`packages/policy`](packages/policy/README.md) | Shared policy schemas and authorization rules. |
| [`apps/web`](docs/webui.md) | Passkey-authenticated Radix administration frontend, served by the bot. |
| [`apps/bot`](apps/bot/README.md) | Primary TypeScript bot built on Pi Durable and used by CI/CD. |
| [`apps/agent-worker`](docs/workerd.md) | Internal workerd service for Pi Durable chat sessions, plus an isolated offline fixture. |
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
- `.env`: ignored credentials and startup settings. Copy it from `.env.example`; keep bot credentials and the administrator ID in bootstrap settings. See [WebUI setup](docs/webui.md#enable-passkey-login) and [sandbox backend setup](docs/gondolin-sandbox.md#vm-backend).

## TypeScript bot

**Upgrading an existing installation?** Do not run the fresh-install commands. Follow the [offline upgrade and rollback procedure](docs/pi-durable-native-upgrade.md#operator-procedure) before changing the checkout or rebuilding. If crossing [admin schema v6](docs/webui.md#upgrade-to-admin-schema-v6), the migration invalidates pending work under the old policy and can pause approved chats.

For a **fresh installation** only, use Docker Compose from the repository root:

```bash
cp .env.example .env
# Fill in the required bootstrap values before starting.
docker compose up -d --build --wait --wait-timeout 180
```

`sumire` owns Telegram, the WebUI, scheduling, permissions, credentials and tool execution. `agent` runs the production workerd bundle on an internal network. It alone mounts `agent-state` at `/data`. No RPC port is published. The networkless `bridge-init` job creates a random 32-byte credential once. Only the two running peers mount `bridge-token`, read-only at `/run/bridge`. Do not put this credential in `.env` or GitHub Actions. Keep the `state`, `events`, `workdir`, `three-project-public`, `agent-state`, `bridge-token` and cache volumes together.

See [Troubleshooting Sumire](TROUBLESHOOTING.md#agent-startup-and-upgrades) for startup failures. Use `docker compose stop` for a normal local shutdown. Do not remove volumes.

### Error tracking

The bot keeps Logfire logs and traces when `LOGFIRE_TOKEN` is configured. Set `SENTRY_DSN` separately to send selected errors to Rustrak or another Sentry-compatible project. See [Sentry-compatible error reporting](apps/bot/README.md#sentry-compatible-error-reporting).

### Coding sandbox

Production coding tools, including CodeMode calls, use disposable Gondolin micro-VMs with per-chat workspaces. Docker still hosts the trusted bot and MCP services. See [sandbox boundaries, deployment requirements, compatibility and rollout gates](docs/gondolin-sandbox.md) before upgrading; previous shared host paths are not automatically exposed.

### WebUI

See [WebUI setup, passkey login, permissions, and recovery](docs/webui.md). The backend defaults to loopback port `17465`, selected after checking `listenr`. After the stack is healthy, send `/admin` to get the local passkey setup URL. For remote access, set `SUMIRE_ORIGIN` and use an existing HTTPS reverse proxy. By default, `compose.yaml` publishes only loopback port `17465`, not port 443.

Set the bot model and thinking level once in **Providers & models**. Review **Tool permissions** (including MCP servers) and **Skills** before approving access. All approved, unpaused Telegram chats use these settings. Sessions, histories, workspaces, and MCP connections stay separate. The bot does not choose a model from credentials or old sessions.

Use **Chats** to approve, pause, resume, or revoke access by Telegram ID. Alternatively, send `/allow` in a private chat or group to request access. The administrator opens the returned link, signs in with a Passkey, and explicitly approves the displayed chat. Confirming a paused chat resumes it. Localhost links must open on the Sumire host. The database controls chat access; environment allowlists do not grant access.

[Interactive Three.js projects](docs/webui.md#threejs-project-publishing) use subdomains of the `SUMIRE_ORIGIN` hostname. Publishing requires wildcard DNS, TLS, and the separate display service. The JSON scene viewer stays at `/three/<id>`.

For coding agents, see [Issues MCP setup](docs/issues-mcp.md) to read feedback and screenshots, or manage issues with OAuth write access.

### Secrets and variables

Administrators manage service credentials and non-confidential values on **Secrets & variables**. Secrets use AES-256-GCM with the host-only `ENCRYPTION_KEY`; saved values are never returned to the browser. Approved bot capabilities read current stored values after settings application, without a bot restart. See [setup, migration, trust limits, and recovery](docs/runtime-config.md).

### Build cache

```bash
docker compose --progress plain build sumire agent
```

Keep the same Docker builder to reuse local cache. Do not use `--no-cache` or prune the cache unless you intend a clean build. GitHub Actions layer caching does not preserve cache-mount contents. A fresh runner can still need downloads after dependency inputs change.

Keep the old `whisper-cache` volume for rollback. ONNX cannot reuse its Python weights. See [local audio operation and verification](apps/bot/README.md#local-audio-transcription) for first-use downloads, native platform requirements, and rollout checks.

`npm run smoke --workspace apps/agent-worker` after `npm ci` tests the offline fixture, not the production deployment. See [workerd](docs/workerd.md) and the [isolated deployment checks](docs/pi-durable-native-upgrade.md#isolated-deployment-checks) for production bundle and rollback testing.

See the [TypeScript app README](apps/bot/README.md) for local development, configuration, and behavior. Before upgrading existing durable conversations, read the [native Pi Durable upgrade and recovery procedure](docs/pi-durable-native-upgrade.md).

The [former implementation plans](https://github.com/narumiruna/sumire/tree/e11673f248fa8f837ccb887ce8d52486bd3f14a0/docs/plans) and their outstanding handoffs remain in Git history. Removing the plans does not confirm acceptance or deployment.

## Node workspaces

Use Node.js 26 or newer for local commands. CI, release workflows, and Docker images use Node.js 26.

The root `package.json` manages the `apps/*` and `packages/*` npm workspaces. Use the root `package-lock.json` for all workspaces; CI rejects workspace lockfiles and a root `npm-shrinkwrap.json`. The `apps/bot` release includes the matching `apps/agent-worker` bundle.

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

After `npm run update`, review the version changes before you run `npm install`.
Keep `@opentelemetry/api` and `@opentelemetry/sdk-trace` within the peer ranges
supported by Logfire. The Polymarket catalog generator uses the TypeScript 6
compiler API, and SDK updates require a separate review of the exposed actions.
When updating `impers`, update the checksum-verified
[libcurl-impersonate bundle](apps/bot/README.md#docker) with it.

When updating Pi or `cheerio-select`, review the root `overrides`. Remove each
one when its dependency chain resolves a patched version of `minimatch` or
`css-what` without it. Run `npm audit` and `npm install-scripts ls` after the
update. Keep the `koffi` install script pinned to the reviewed version. The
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

The [Deploy workflow](.github/workflows/deploy.yml) runs when a `@narumitw/sumire@*` tag is pushed, for example `@narumitw/sumire@0.17.0`. Branch pushes and tags for other workspaces do not trigger deployment. Manual runs through `workflow_dispatch` accept `main`, a Sumire release tag, or the migration branch `narumi/feat/workerd-agent-runtime`. The migration branch uses the same production runner and data. It is not a preview environment.

A trigger does **not** authorize a deployment. The dedicated self-hosted runner requires Node.js 26+, Docker Compose, a private backup directory outside the checkout and a one-use [operator approval](docs/pi-durable-native-upgrade.md#maintenance-approval). The workflow stages the new tools separately. It stops the old owners and verifies a matching image and volume backup before replacing the checkout or building either service. A failed rollout requires operator review, never automatic rollback.

## Security

Never commit `.env`, bot tokens, API keys, cookies, private URLs, or sensitive personal data. Keep `instructions/` free of secrets.

## Historical chat attachments

See [Chat attachment history](docs/chat-attachments.md) for opt-in scoped photo/document search and retrieval.
