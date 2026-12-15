# Troubleshooting Sumire

On the Sumire host, [check Docker logs first](#docker-on-the-sumire-host). From any machine with read access, use [Logfire](#logfire) to inspect the **`bot`** project and the **`sumire`** service. Use the same incident window and time zone for both sources.

Keep diagnosis read-only unless the operator requests changes. Do not restart services, change configuration, delete logs or state, install tools, initiate login, or create credentials. If a source is unavailable, report the specific limitation and continue with the other source.

## Docker on the Sumire host

Find the running bot by its Compose service label:

```sh
docker ps --filter label=com.docker.compose.service=sumire
```

If there is no match, check stopped containers:

```sh
docker ps -a --filter label=com.docker.compose.service=sumire
```

Replace `CONTAINER_ID` with the returned ID of the container that ran during the incident. Do not assume a container name.

```sh
docker logs --since 30m --tail 200 --timestamps CONTAINER_ID
```

For an older incident, set `--since` and `--until` to timestamps that include the time zone. Keep a line limit. Do not use `--follow` or request unbounded output.

## Agent startup and upgrades

Inspect the matching Compose **project** as well as the service. The deployment workflow removes `.env`, so you can use Docker labels without reconstructing secrets. Run from the deployment root:

```sh
docker ps -a --filter "label=com.docker.compose.project=${PWD##*/}" --format '{{.ID}} {{.Label "com.docker.compose.service"}} {{.Status}}'
docker inspect --format '{{.Image}} {{.State.Status}} {{.State.ExitCode}}' CONTAINER_ID
docker logs --since 15m --tail 100 --timestamps CONTAINER_ID
```

1. `bridge-init` should exit with code 0. A missing, invalid or unreadable credential blocks startup. Do not print the credential, inspect the full environment, rotate one peer alone or delete the token volume.
2. `agent` must run on the private bridge with its own `agent-state` volume. `sumire` health requires an authenticated response from `agent:8787/ready` **and** a successful admin probe. A working WebUI alone is insufficient. No RPC port is published. Do not expose ports or bypass authentication for diagnosis.
3. For a migration or authorization failure, record only the stage, time, image IDs and sanitized error classification. Missing markers, a wrong volume or an incomplete import require review of **all** chats. Never delete state, point the old image at migrated data, start another poller or run the offline fixture as a substitute.
4. A failed approval, backup, build or health check is not permission to retry. Check whether the old owner stopped and whether any new work was admitted. Follow the [operator recovery procedure](docs/pi-durable-native-upgrade.md#rollback-and-limits) before any restart. Keep archive manifests, restore configuration, health logs and identifiers private.

## Logfire

In the Logfire UI, open project `bot`, select the incident window, and filter by `service_name = 'sumire'`. Start with `telegram.request` and [trace the request](#trace-a-request).

### Check CLI access

From the repository root, check which executables are available. The Python CLI and the repository CLI use separate logins.

```sh
command -v logfire
test -x node_modules/.bin/logfire && echo 'Repository CLI available'
```

Use an available executable for all checks in the same session. Read its `--help` and each subcommand's help before use. Add `--non-interactive` only if the CLI supports it, as in this Python CLI example:

```sh
logfire --help
logfire whoami --help
logfire --non-interactive whoami </dev/null
logfire projects list --help
logfire --non-interactive projects list --json </dev/null
```

For the repository CLI:

```sh
node_modules/.bin/logfire --help
node_modules/.bin/logfire whoami --help
node_modules/.bin/logfire whoami </dev/null
node_modules/.bin/logfire mcp projects --help
node_modules/.bin/logfire mcp projects </dev/null
node_modules/.bin/logfire mcp query run --help
```

| Result | What to check |
| --- | --- |
| `whoami` reports a login but exits with an error | The current directory may lack project credentials. Read the message, not just the exit code. |
| `login_required` | Check which executable reported it. A Python CLI login does not authenticate the repository CLI. |
| `bot` appears in the project list | Confirm that the account can read telemetry for that project. Listing it does not prove read access. |
| No query command | Use the Logfire UI or another available read-only interface. Do not guess a command. |
| No matching records | Check the project, service, and time zone. On the host, check stderr for `telemetry.*` errors and suppression notices. Queuing a record does not prove Logfire received it. |

Before querying, confirm the login, project, and read access separately. Limit each query to the incident window, service `sumire`, and a fixed number of results.

## Trace a request

For an admitted AI request, find `telegram.request` for the incoming message, `pi.submit` for agent work, and `telegram.deliver` for the response. A completed span does not prove success. Both success and cancellation can have OpenTelemetry status `UNSET`. Operational failures set `ERROR`; ordinary cancellation does not.

| Question | Evidence |
| --- | --- |
| Which event occurred? | Use `event.name`, not the human-readable summary. |
| Which messages belong together? | Match `telegram.chat_id`, `telegram.update_id`, and `telegram.message_id`. On delivery, `telegram.message_id` is the source input. `delivery.message_id` is a confirmed outgoing message. |
| Which work produced the answer? | Match `pi.session_id`, `pi.conversation_id`, `pi.request_id`, `pi.submission_id`, and `pi.task_id` when present. Settlement `pi.entry_id` is the native answer ID. A transport checkpoint uses `conversationId:entryId`. |
| Did the tool succeed? | Match `pi.tool.start` and `pi.tool.end` by `pi.tool_call_id` within the request. Check `pi.tool_name` and `pi.success`. The bot can answer even if a tool failed. |
| What was the outcome? | Check `telegram.outcome`, `pi.outcome`, `delivery.outcome`, and `recovery.outcome`. Distinguish rejected input, unavailable results, failure, cancellation, and admission of steering or follow-up input from a delivered answer. |
| What failed? | Check `error.type`, `error.code`, `error.cause.*`, `http.response.status_code`, and `http.request.method`. A handled download or model failure is not a successful request. |

### Attachments and delivery

- `telegram.download` records attempts, streamed bytes, size limit, phase, and outcome. The byte count includes discarded partial attempts. A rejection based on metadata alone has zero network attempts.
- For generated media, check `telegram.deliver` and its image and text component spans. The failure stage distinguishes file reads, Telegram uploads, receipt recording, text delivery, and acknowledgement. A confirmed upload is not proof of a saved receipt.
- Root `delivery.bytes` counts image bytes read during that attempt. Component `delivery.bytes` gives the image size, not proof of upload. `delivery.confirmed_components` includes earlier confirmations. Do not repeat an ambiguous upload to obtain better telemetry.

### Recovery after a restart

Recovery runs in the background. `telegram.recovery` records scheduling, not completion. Check each `telegram.recover_response` for delivered, incomplete, cancelled, or failed transport. Match durable IDs across restarts because the trace ID can change.

Check `telegram.acknowledge` separately for an acknowledged, pending, or cancelled receipt. The registry can acknowledge a response after its recovery span closes. An acknowledgement failure leaves work pending and does not trigger an immediate upload retry.

### URL loading and publication

`url.load` and `morsel.publish` contain metadata only. For a URL load, check the loader, source, attempts, diagnostics, length, truncation, outcome, and final hostname on success. Compare `telegram.input_url_fingerprint` with `url.fingerprint` within one process. Different spellings of an equivalent URL can produce different fingerprints. The HMAC key changes on restart.

For user-facing errors, see [URL failure messages](apps/bot/README.md#url-failure-messages). For a missing interactive project link, check whether the creator received and confirmed the [Three.js project preview](docs/webui.md#threejs-project-publishing). A ZIP or HTML attachment does not confirm publication.

### Three.js preview failures

Use the same bounded UTC window for Docker and Logfire. First [check local logs](#docker-on-the-sumire-host). For example, to see only the Three.js events in a ten-minute window, substitute the incident dates:

```sh
docker compose logs --no-color --since 2026-12-13T09:40:00Z --until 2026-12-13T09:50:00Z --tail 2000 sumire |
  grep -F '"event.name":"three.'
```

1. **No canvas:** Check the four [scene permissions](apps/bot/README.md#share-a-3d-scene) and the current sender. Follow `three.canvas.delivery` from admission through `ready` to `receipt` by `pi.request_id`. Elapsed time starts at canvas admission. A starter scene is not a Telegram receipt. If delivery is uncertain, do not resend or resume drawing automatically. The original withdrawal button still works if Telegram accepted the message.
2. **No changes:** Check `three.canvas.revision` for the stored revision, rejection, cancellation or withdrawal. The last successful drawing remains available after a failure or cancellation. `three.canvas.sync` aggregates successful status checks, scene payloads sent, failures and returns to successful HTTP service across viewers at most once a minute, plus shutdown. A successful response does not prove that any browser rendered it. Check with two independent anonymous browsers.
3. **No program preview:** Find `three.project.attempt` and match its `pi.tool_call_id`. An unlinked reply, missing permission or busy worker can stop an attempt before a VM starts. Check `three.worker.failure` first, then `three.worker.summary` for total duration, last step and cleanup. A missing or invalid `three.protocol` means the guest detail is incomplete. Do not infer readiness from an absent sample.
4. **No public program link:** Follow `three.project.delivery` from `save` through the desktop and mobile screenshots, disclosure, binding and confirmation button. `waiting_approval` requires the creator's action. Correlate that button's `delivery.message_id` with the callback's `telegram.message_id` in the original chat and time window; message numbers alone are not globally unique. A callback need not have a tool ID. A rejected or failed confirmation is not approval. If confirmation succeeded but the notification failed (`published_notification_failed`), the release is already public. Ask the creator to use the same confirmation button again to finish delivery. Do not rebuild. A Telegram text reply alone proves none of these steps.

In the Logfire `bot` project, replace the example ID with one observed call. This query selects log events, not the associated timing spans:

```sql
SELECT start_timestamp, attributes->>'event.name' AS event,
       attributes->>'three.stage' AS stage, attributes->>'three.step' AS step,
       attributes->>'three.duration_ms' AS elapsed_ms,
       attributes->>'operation.outcome' AS outcome,
       attributes->>'three.reason' AS reason, attributes->>'error.code' AS code
FROM records
WHERE service_name = 'sumire'
  AND start_timestamp >= '2026-12-13T09:40:00Z'
  AND start_timestamp < '2026-12-13T09:50:00Z'
  AND attributes->>'pi.tool_call_id' = 'EXAMPLE_CALL_ID'
  AND attributes->>'event.name' LIKE 'three.%'
ORDER BY start_timestamp
LIMIT 200
```

Count only `three.worker.summary` logs for worker attempts. For step counts use only `three.worker.stage` end logs, **not** both those logs and the matching spans. The start event identifies work in progress. Wait events at 15 and 45 seconds report the latest available sample, not new page observations. `three.budget_ms` is the step budget; `three.remaining_ms` is the phase budget remaining.

- Check input, build VM, Vite, artifacts and build VM close before diagnosing the separate render VM or browser launch.
- For each viewport, check context creation, navigation, WebGL and the first visible draw. Compare pending requests at `resources` with the settled frame, page state, pause, capture and verification. An asset failure identifies a category and reason, not a path. Check bundled files and relative paths locally.
- A guest page or step timeout differs from a host deadline, cancellation or VM interruption. Context close, browser close and VM cleanup have separate timings. A long interval between old markers can include cleanup. Do not interpret a 51-second `desktop_idle` interval as 51 seconds of network activity.

**Synthetic ARM64/QEMU example, not a production diagnosis:** With diagnostics alone, 5,400 animated meshes reached desktop resources with zero pending requests and timed out there after 20.1 seconds. A delayed model and texture still had two requests pending at capture. Capture timed out after 35.4 seconds; browser shutdown added 27.8 seconds. Run the [offline fixtures](packages/three-projects/resources/README.md#offline-smoke-test) to compare the same inputs, both PNGs, first failures and cleanup on the target architecture.

**Rollout and recovery:** Obtain permission for a minimized failing sample or have its owner compare the same revision locally. Use an isolated environment without credentials, production databases, workspaces or publication volumes. Keep private material and raw results out of Git and PRs. The original failure remains unverified until this comparison passes. After separate deployment approval, verify logs in Docker and Logfire, anonymous viewing during generation from outside the chat, and wildcard DNS and TLS. Have the creator confirm publication and test canvas and program withdrawal separately.

Stop new writes on incorrect bindings, lost isolation, leaked data, incomplete screenshots or cleanup failures. Close affected public routes before reverting to code that cannot enforce current visibility. Restore a compatible bot, WebUI, guest images and schema together. The new scene database uses schema version 2; older binaries can refuse to open it. Preserve receipts, drafts, releases and Durable state. Do not replay tools or republish on recovery. Validate offline success, cancellation and existing public visibility before reopening ingress.

## Telegram polling failures

| Symptom | Interpretation and next check |
| --- | --- |
| `telegram.polling.failed`, for example `ECONNRESET` | The bot retries every five seconds and honors Telegram's `retry_after` when rate-limited. It logs at most one warning per minute during an outage, then `telegram.polling.recovered` on success. If warnings continue, check outbound HTTPS to `api.telegram.org`, including the VPN, proxy, and firewall. |
| `401` | Telegram rejected the bot token. Polling stops immediately. Do not print the token. |
| `409` | Check for a competing poller. Polling stops immediately. |
| Other persistent polling failures | The runner stops after its 15-hour retry window. |

Fatal polling errors are redacted. The process exits with a nonzero status so Compose can restart the service.

## Report findings safely

Report the time window, event names, outcomes, and any missing evidence. Omit credentials, private URLs, identifiers, and raw conversation content. Do not paste raw logs into issues or pull requests.

If a Telegram token appears in historical logs, notify the operator. **Only as an authorized remediation**, revoke it via @BotFather, replace `BOT_TOKEN` in the authoritative secret store, and follow the [maintenance procedure](docs/pi-durable-native-upgrade.md#maintenance-approval) to recreate the service. See [historical telemetry handling](apps/bot/README.md#operator-verification-and-historical-data).
