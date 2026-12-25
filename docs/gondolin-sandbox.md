# Coding tools: QEMU and native execution

Both backends expose `read`, `write`, `edit`, and `bash` to Pi. Direct and CodeMode calls use the same backend and permissions. The bot never switches to native execution when a VM fails.

## VM backend

| `BOT_VM_BACKEND` | Execution | WebUI permissions |
| --- | --- | --- |
| `qemu` (local default) | Disposable Gondolin VMs | `read`, `write`, `edit`, `bash` |
| `native` (GitHub Actions deployment default) | Restricted file tools and offline `just-bash` | `native_read`, `native_write`, `native_edit`, `native_bash` (off by default) |

For [live canvas edits](webui.md#canvas-working-files), both backends also mount the selected `/threejs/<canvasId>/` alongside `/workspace`. Direct and nested calls require the usual coding and live grants plus a confirmed canvas binding. A URL or path grants no workspace access. The bot mounts no other canvas. The private directory `.telegramagent/threejs/<canvasId>` survives a backend switch or `/reset`; the two backends still store chat files separately.

### Native files and permissions

**Use native only for trusted chats.** The bot enforces file access in the application, not in a VM. Anyone who can address the bot in an active chat can use the shared permissions. Untrusted messages, pages or files can prompt the model to misuse them. Neither this restriction nor CodeMode’s QuickJS sandbox covers MCP servers or other host tools.

Native `read`, `write`, `edit`, and `bash` use the same virtual paths, directly and through CodeMode. A failed operation never falls back to unrestricted host files or the system shell.

| Path seen by Pi | Access and lifetime |
| --- | --- |
| `/workspace` | The current chat’s working directory and shell `$HOME`. All users and topics in the chat share its files across calls and restarts. No other chat’s workspace is mounted. |
| `/threejs/<canvasId>/` | Only the live canvas authorized for this request. Its editors share working files, including unpublished changes. |
| `/workspace/telegram-attachments/` | Files saved by `read_chat_attachment`. Its `path` result uses the virtual path. |
| `/skills/<name>` | Only enabled skills from the bot’s configured skill directories and bundled packages. Native ignores the host user’s Pi skills. Each skill’s `SKILL.md` and reference files are read-only. Selecting a skill does not grant tool permissions. |
| `/tmp` and shell system directories | Temporary virtual storage for one shell call. The host’s `/tmp` is not mounted. |

Grant `native_read`, `native_write`, `native_edit`, and `native_bash` separately. **Disabling `native_write` does not make the workspace read-only.** An edit reads and changes its target. Pi’s shell can read and write both mounted workspaces without any file tool permissions. Both `native_read` and `native_bash` allow reading enabled skills.

On these mounts, use regular files and directories. Native tools reject symbolic links, files with multiple hard links and special files. Pi’s `read` scans files in bounded chunks. Native `read`, `edit` and shell file reads reject files over 20,000,000 bytes. This is not a disk quota.

- `native_bash` runs [just-bash](https://github.com/vercel-labs/just-bash/tree/main/packages/just-bash) in a fresh Node.js worker for each call.
- [`/bash <command>`](../apps/bot/README.md#direct-shell-command) requires both `native_bash` and an enabled, unpaused `/bash` in [**Slash commands**](webui.md#slash-commands). Turning off the command leaves Pi's shell permission intact. The command runs offline in the chat's `/workspace` without Pi, skills or a canvas mount. QEMU never runs this command.
- The shell has no network, host environment, GitHub or Otter tokens, or host program fallback. Use built-in commands such as `rg`, `sed` and `jq`. To run `git`, `gh`, `otter`, `ffmpeg`, Node.js or Python, switch to QEMU and review the separate `bash` permission.
- The bot runs up to four shell workers at once. Each call has a 30-second limit including queue time. A shorter `timeout` takes precedence. The worker uses the hardened execution limits and returns stdout followed by stderr when the command finishes. For Pi calls, if the result exceeds 2,000 lines or 50 KiB, the tool returns the tail and saves the full result at `/workspace/.bash-output-<id>.txt`. Use `fullOutputPath` to read it in a later call. Remove these files when no longer needed.
- The native runtime image omits the Gondolin SDK, QEMU and all guest images. The shared build still compiles the TypeScript packages. [Native Three.js builds and previews](webui.md#enable-project-publishing) run in a separate offline container, not in the bot's shell. The WebUI, webhook and viewing existing JSON scenes do not need that worker.

### Native upgrades and rollback

1. Before upgrading, [drain work and pending replies, stop the bot and back up its state and workspaces together](webui.md#backup-and-recovery). Keep the previous image. Review existing workspaces for sensitive files and links before reopening access.
2. Rebuild and recreate the bot as described [below](#switch-or-roll-back). No files move. Chat files, attachments and saved output stay in `.telegramagent/sessions/<chat-id>/native-workspace`. The upgrade does not rewrite history or change saved permissions. **Old absolute host paths no longer work.** Open an existing file as `project/index.html` or `/workspace/project/index.html`. QEMU uses a different directory on disk even though it also shows `/workspace`.
3. In trusted test chats, verify existing files, read-only skills, separate workspaces, session history and pending replies. Stop rollout if one chat can access another’s files, a skill can be changed, or data or replies are missing.

**Before restoring an older image**, disable all four native coding permissions in **Tool permissions** and confirm the change was applied. Older `native_read`, `native_write` and `native_edit` can access host files as the bot user. Do not reopen access with the previous grants. Check workspace contents, history and pending deliveries after rollback. For this filesystem change, restore a consistent backup only if data was damaged; do not overwrite newer files. Switching to QEMU does not restore native data.

### Switch or roll back

1. Wait for active requests and deliveries to finish. Pause untrusted chats. Back up state and workspaces together, and retain the previous image. A backend switch cancels pending work when a chat reopens. It does not erase history, migrate workspace files or revoke stored permissions. Review saved grants before switching back.
2. For Docker Compose, set `BOT_VM_BACKEND=native` or `BOT_VM_BACKEND=qemu` in the root `.env`. Rebuild and recreate from the repository root. For a bot without project hosting, run `docker compose up -d --build --force-recreate --wait sumire`. For projects, follow [project setup](webui.md#enable-project-publishing) for the selected backend. When returning to QEMU, stop the unused native worker with `docker compose --profile three-native stop three-worker`. Do not delete volumes. A restart alone does not reload configuration, and a mismatched image refuses startup.
3. For GitHub Actions, `deploy.yml` uses `native` when the repository **variable** `BOT_VM_BACKEND` is unset or empty. Set it to `qemu` to keep VM isolation for coding tools. With `SUMIRE_ORIGIN` set, deployment starts the display service for both backends and the offline worker only for native. It stops unused services without deleting published artifacts. Review existing grants before upgrading: identified members of the original approved group and topic can publish on an existing live canvas by replying to it. Only standalone sites use the wildcard route and display service.
4. In **Tool permissions**, review the grants for the selected backend and save. For nested calls, also allow `codemode`. On a trusted staging chat, write a temporary file, edit and read it through CodeMode, and check it with Bash. Confirm the expected directory and that a disabled tool is unavailable. For QEMU, also run the [VM checks](#verification-and-rollout-gate) before reopening access.

The remaining sections describe **QEMU only**.

## Boundary and lifecycle

- Pi Durable, model access, authorization, the administration database, and Telegram delivery stay in the trusted bot process.
- Each coding-tool call runs in a disposable VM. At most four VMs run per bot factory, each with one vCPU and 512 MiB of guest memory. VM creation, boot, and policy failures return errors. There is no host fallback.
- Commands have a 300-second default deadline and can request up to 3,600 seconds. File operations have a 300-second deadline. Boot readiness has a separate 30-second limit.
- Cancellation and owner shutdown close the VM, not just the local wait for a command.
  - The SDK cannot cancel image resolution in `VM.create()`. If setup is cancelled, the call waits for setup to finish and closes any VM it creates before returning. It does not dispatch guest code.
- `read` applies the active model's image size and byte limits to direct and nested calls. CodeMode receives file text or an image block. You can pass the block to `image()`.

**What persists across calls**

- The host directory `.telegramagent/sessions/<chat-id>/workspace` appears as `/workspace` and survives VM disposal and restart. Only the selected live canvas can add another writable host mount. The SQLite database and other chats' workspaces are not mounted. Each VM mounts only the skill directories enabled in the shared bot policy, read-only, under `/skills/<name>`. Prompts use those guest paths.
- The root disk, `/root`, `/tmp`, ad-hoc packages, background processes, and shell state do not survive a tool call. Keep general scripts, repositories and outputs under `/workspace`, and live project files in the selected canvas root. Include any related background work in the same shell command.
- Shell output streams to Durable's bounded output channel. Full output is written to `/workspace/.sumire-output`. A later tool call can read retained output. The output channel's size limit is not a disk quota: operators must budget space and clean up retained workspace files and output.
- The bot does not copy old shared `/workdir` content automatically. While the bot is stopped, an operator can copy reviewed, non-secret project data to an individual workspace. Do not mount the entire old workspace, bot home, application directory, Docker socket, credential files, or state directory. Old transcript paths do not authorize host access.

## Network and credentials

Only `bash` VMs receive a network interface. Outbound connections must use HTTPS to an allowlisted public host. Gondolin uses synthetic DNS and blocks internal ranges. It rejects plain HTTP and allows no SSH, raw TCP, ingress, or WebSocket exceptions. Gondolin policy also applies to redirects and resolved destination IPs.

See the [fixed HTTPS host allowlist](../packages/pi-gondolin/src/gondolin.ts). It is not set through environment variables. General public URL reading remains a separate trusted host tool with its existing SSRF checks; it does not grant the guest general network access. Use `read_url_content` with the `load-public-url` skill.

The guest does not inherit the bot's environment, PATH, home or provider credentials. On each shell call:

- The applied GitHub credential is freshly resolved and supplied only to the host's secret substitution policy, scoped to `api.github.com` and `github.com`.
- Existing `OTTER_TOKEN` is scoped only to the CLI's default `otter.narumi.dev` service. A custom Otter service is not implicitly trusted.
- Guest environment entries contain high-entropy placeholders, never those real token values. Authorization and credential identity are rechecked after setup and on outbound requests. No request headers or secret values are logged by this integration.

Secret substitution is not API authorization: an agent with `bash` permission can still use an authorized GitHub/Otter account. A trusted destination that reflects headers can expose a substituted credential. Restrict account permissions and operations, not just hostnames. Bodies, URL paths, SSH, and arbitrary client-side cryptographic signing are not covered by header substitution. Adding a secret destination does not automatically add it to the network allowlist.

## Image and deployment

The [pi-gondolin workspace](../packages/pi-gondolin/README.md) owns the coding VM runtime, adapters and guest resources. The dependency is pinned to the published `@earendil-works/gondolin@0.14.0`. Its JavaScript controller is **not** the newer, unreleased native-daemon architecture on the upstream `main` branch. This integration does not require or claim to install `gondolind`.

### QEMU guest

Sumire explicitly requests QEMU for every coding-tool VM. The SDK's `GONDOLIN_VMM` variable cannot override this choice. Sumire does not support libkrun because the Gondolin 0.14.0 runner does not guarantee that file-tool VMs stay offline.

Docker builds a guest image from `packages/pi-gondolin/resources/image.json`, using the SDK-matched sandbox helpers and Alpine 3.23.7. It includes Bash, Node/npm, Python/uv, curl, Git, GitHub CLI, ripgrep, file utilities, ffmpeg, and the root-lockfile's Otter CLI with its license. On ARM64, the build extracts the raw Linux Image from Alpine's EFI zboot kernel and updates the Gondolin manifest before packaging. Without this step, QEMU 7.2 direct boot never reaches guest readiness. The x86-64 kernel is unchanged.

The trusted container includes architecture-matched QEMU, `qemu-img`, and the required iPXE device ROMs; it does not receive a privileged flag or Docker socket. Guest assets are copied into `/opt/gondolin/guest`, the fixed path the bot uses. A separate cache volume stores Gondolin image metadata and its private TLS CA, never mounted in the guest.

Docker initializes new `gondolin-cache` volumes from the image's `app`-owned `/app/.cache/gondolin` directory. If an existing volume has a root-owned cache directory and Gondolin reports `EACCES` when creating `ssl`, repair the directory from the repository root. This preserves the volume and does not restart the bot.

```sh
docker compose exec -T --user root sumire chown --no-dereference app:app /app/.cache/gondolin
docker compose exec -T sumire test -w /app/.cache/gondolin
```

To build a guest outside Docker, install `cpio`, `lz4`, and `e2fsprogs`, then run from the repository root:

```sh
npx gondolin build --config packages/pi-gondolin/resources/image.json --output ./gondolin-guest
# On ARM64, add --arch aarch64 to the build command. The config defaults to x86_64.
node packages/pi-gondolin/resources/normalize-kernel.mjs ./gondolin-guest
```

When running the bot directly, install QEMU, `qemu-img`, and the required device ROMs, and make the built guest assets available at `/opt/gondolin/guest`. The standalone smoke check can take a different local directory as an argument.

Do not build using real secrets in the image configuration. Review/pin guest package inputs and image checksums for a stricter supply-chain policy; this config pins the Alpine release and SDK/helper version, not every APK dependency.

KVM is not enabled by the default Compose configuration. Without accessible hardware acceleration, QEMU uses TCG and can be substantially slower or incompatible with a particular host/image combination. Granting `/dev/kvm` requires an operator-reviewed Compose override with the device and its group, not `privileged: true`. Validate the exact host, seccomp profile, guest image and backend before rollout. Do not weaken isolation or enable host execution to pass a health check.

## What remains trusted

MCP servers (including stdio processes), URL/media conversion, image preparation/generation, publishing, and other explicitly authorized application tools are still host or external services. They do not become sandboxed because CodeMode's shell runs in a VM. Review their capabilities and credentials separately. Host-side approved mount providers and image preparation remain part of the trusted computing base.

This is not protection against a malicious host account, VMM vulnerabilities, side channels or complete denial of service. Writable mounts retain potentially hostile modifications across calls. Commands with external effects remain replay-unsafe; only reads are replay-safe. No claim of exactly-once effects, independent security audit, or production rollout is made.

## Verification and rollout gate

`packages/pi-gondolin/tests/` and `apps/bot/tests/gondolin.test.ts` cover real Durable direct/nested dispatch with a mocked VM transport, VM cleanup, failed creation, revocation during setup, late creation after cancellation, shutdown, capacity cancellation, guest path mapping, egress/IP policy, placeholders, and the actual published host provider's symlink rejection. Existing harness/transport fixtures explicitly inject local execution; they do not count as VM execution tests.

Results on 2026-11-24:

- Root `format:check`, `lint`, `typecheck`, `build`, and `git diff --check` passed.
- The focused sandbox/skill suite passed 18 tests at default timeouts.
- A complete bot run passed 2,297 tests across 146 files with `npm --ignore-scripts test --workspace @narumitw/sumire -- --testTimeout=30000 --hookTimeout=30000 --maxWorkers=2`. The other workspaces passed 2,014 tests.
- Root `npm test` did **not** pass at the default 5-second test timeout. The latest attempt with constrained workers had four timeouts in existing bulk notification, chat-directory capacity, and provisional MCP-registration cases. The repository's source timeouts were not relaxed. The separate passing suites do not count as a clean default all-workspace run.

Real VM execution and a full Docker image build must also pass before rollout. Earlier ARM64 tests timed out with the bundled guest even after installing the required iPXE ROMs. In a later offline comparison, the same container under QEMU 7.2.22 TCG timed out with Alpine's EFI zboot kernel and passed with the extracted Linux Image. The comparison did not require `/dev/kvm` or a change to the seccomp profile.

The service health check does not boot a VM. Before deploying a built container image, run the offline VM smoke test with the deployment seccomp profile and no bot state, credentials, or container network:

```sh
docker run --rm --init --network none \
  --security-opt "seccomp=$PWD/apps/bot/resources/chromium/seccomp-profile.json" \
  --entrypoint node sumire:local /app/apps/bot/scripts/check-gondolin.mjs
```

For a local guest build, run `node apps/bot/scripts/check-gondolin.mjs ./gondolin-guest` after building the bot. This check exercises guest commands and bundled tools, read/write symlink denial, workspace persistence, and fresh rootfs state.

On 2026-11-27, the full ARM64 Docker image built successfully and passed this check on OrbStack using QEMU 7.2.22 TCG and the deployment seccomp profile.

The takeover branch passed this offline check on Linux x86_64: the Docker `gondolin-image` target built guest `5e765c06-afa5-5a98-87ca-0f35ef3e6f35`, and a separate Debian Bookworm test container ran it as a non-root user with QEMU 7.2 TCG and no container network. The full production image build stopped at a Debian package checksum mismatch. This smoke pass does not verify the production image or the staging checks below.

On a staging host, verify all of the following before rollout:

- Command execution and exit status; read, write, multi-edit, and images; and follow-up reads of truncated output.
- Per-chat isolation, denied symlink escapes for reads and writes, and read-only skill mounts.
- Blocked metadata and private destinations and redirects; handling of wrong credential destinations.
- Cancellation with a delayed write, owner shutdown, and no QEMU child processes left running.
- Approved GitHub and Otter reads, without logging credentials.

Measure cold and warm startup, peak memory, and command latency. Do not merge or deploy based only on mock test results.

References: [v0.14.0 VM API](https://github.com/earendil-works/gondolin/blob/v0.14.0/docs/sdk-vm.md), [VFS](https://github.com/earendil-works/gondolin/blob/v0.14.0/docs/vfs.md), [network](https://github.com/earendil-works/gondolin/blob/v0.14.0/docs/sdk-network.md), [secrets](https://github.com/earendil-works/gondolin/blob/v0.14.0/docs/secrets.md), [security model](https://github.com/earendil-works/gondolin/blob/v0.14.0/docs/security.md), [Docker security](https://docs.docker.com/engine/security/).
