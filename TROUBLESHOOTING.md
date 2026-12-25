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

For user-facing errors, see [URL failure messages](apps/bot/README.md#url-failure-messages). For interactive projects, distinguish the original [live canvas](docs/webui.md#threejs-project-publishing) from standalone projects. Neither screenshots nor a link in a Telegram reply prove publication.

### Three.js preview failures

Use the same bounded UTC window for Docker and Logfire. First [check local logs](#docker-on-the-sumire-host). For example, to see only the Three.js events in a ten-minute window, substitute the incident dates:

```sh
docker compose logs --no-color --since 2026-12-13T09:40:00Z --until 2026-12-13T09:50:00Z --tail 2000 sumire |
  grep -F '"event.name":"three.'
```

1. **No canvas:** Check the [three live canvas permissions](apps/bot/README.md#share-a-3d-scene), project worker and current sender. Follow `three.canvas.delivery` from admission through `ready` to `receipt` by `pi.request_id`. A blank scene is not a Telegram receipt. If delivery is uncertain, do not resend or publish automatically. The withdrawal button still works if Telegram accepted the message.
2. **No changes:** Check `three.canvas.revision` for withdrawal and `three.project.delivery` for publication. A failed or cancelled update leaves the previous project visible. `three.canvas.sync` aggregates status checks, scene payloads, failures and recoveries across viewers. Successful HTTP delivery does not prove rendering. Check with two independent anonymous browsers.
3. **Build or render failure:** Check `three.reason` on `three.project.attempt`. At admission, `unlinked` means the reply did not resolve to an eligible target, not that a grant is missing. For a new work, look for `three.canvas.delivery` with step `receipt` and outcome `delivered` under the same `pi.request_id`. For a live edit or retry, check the original public canvas message or confirmed linked reply, sender, chat and topic. After `/reset`, reply to the original canvas. For `permission_denied`, check the applied tool permissions. If the worker ran, use `pi.tool_call_id` to find `three.worker.failure` and `three.worker.summary` for total duration, last step and cleanup. Do not infer readiness from an absent sample. Sumire does not substitute a JSON drawing.
4. **Project missing from a live canvas:** Match `three.project.delivery` with step `publish` and outcome `completed` to the request. A successful live build does not send screenshots or ask for confirmation. Check `projectRevision` in `/live` independently of the drawing revision. Verify `/three/<id>/project/<revision>/index.html` and relative assets through the same HTTPS proxy. Preserve the sandbox, framing and CORS headers. A withdrawn canvas, an old revision or an integrity failure returns 404. If an older viewer still requests a subdomain, reload the canvas after upgrading the bot and web assets together.
5. **Standalone or pre-upgrade preview:** Follow `three.project.delivery` from `save` through screenshots, disclosure, binding and confirmation. `waiting_approval` requires the creator's action. Match the outgoing `delivery.message_id` to the callback's `telegram.message_id` in the original chat. If the outcome is `published_notification_failed`, the release is already public. Use the same confirmation button to finish delivery. Do not rebuild. Only standalone sites depend on wildcard DNS and TLS.

**Missing working files:** Check the live and coding grants and the [selected canvas root](docs/webui.md#canvas-working-files). Pi should pass `/threejs/<canvasId>` as the live build `path`. Legacy relative paths resolve inside that canvas, never the chat directory. Use `just_bash` on Native or `bash` on QEMU to inspect the mount. Native host `bash` and Telegram `/bash` do not use virtual mounts and are not sandboxed. A release snapshot may differ from unpublished work. Never replace the working files from it. For an older project, follow the creator-confirmed copy procedure only if the root is empty.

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

- Check the input snapshot, build and artifacts before diagnosing render or browser launch. `build_native` and `render_native` select the offline Compose worker. For `native_interrupted` or an unavailable worker, check `docker ps -a --filter label=com.docker.compose.service=three-worker`, the deployment profile and the worker's health. The socket health check does not launch Chromium. A missing worker does not cause a fallback to QEMU or execution in the bot. QEMU uses `build_vm` and `render_vm`.
- For each viewport, check context creation, navigation, WebGL and the first visible draw. Compare pending requests at `resources` with the settled frame, page state, pause, capture and verification. An asset failure identifies a category and reason, not a path. Check bundled files and relative paths locally.
- A page or step timeout differs from a host deadline, cancellation or worker interruption. Context and browser closure have separate timings. Only QEMU reports VM cleanup. A long interval between old markers can include cleanup. Do not interpret a 51-second `desktop_idle` interval as 51 seconds of network activity.

**Synthetic ARM64/QEMU example, not a production diagnosis:** With diagnostics alone, 5,400 animated meshes reached desktop resources with zero pending requests and timed out there after 20.1 seconds. A delayed model and texture still had two requests pending at capture. Capture timed out after 35.4 seconds; browser shutdown added 27.8 seconds. Run the [offline fixtures](packages/three-projects/resources/README.md#offline-smoke-test) to compare the same inputs, both PNGs, first failures and cleanup on the target architecture.

**Rollout and recovery:** Obtain permission for a minimized failing sample or have its owner compare the same revision locally. Use an isolated environment without credentials, production databases, workspaces or publication volumes. Keep private material and raw results out of Git and PRs. The original failure remains unverified until this comparison passes. After separate deployment approval, verify logs in Docker and Logfire, anonymous viewing from outside the chat, automatic publication on the original link and file rejection after withdrawal. Check wildcard DNS and TLS only for standalone sites.

**Verify new works from replies:** In authorized staging with the isolated worker and live tools enabled, reply to an unrelated bot answer to request a new public work. Use only assets cleared for publication. Test a direct final and a checkpoint followed by a final. For each work, open the single link in two anonymous browsers. Verify that the current version and its assets load without another reply, confirmation or refresh. Check `projectRevision` in `/live`; polling can skip intermediate versions.

Stop new writes on incorrect bindings, lost isolation, leaked data, incomplete screenshots or cleanup failures. Close affected public routes before reverting to code that cannot enforce current visibility. Restore a compatible bot, WebUI, guest images and schema together. The new scene database uses schema version 2; older binaries can refuse to open it. Preserve [private working files, receipts, drafts, releases and Durable state](docs/webui.md#project-recovery). Do not replay tools or republish on recovery. Validate offline success, cancellation and existing public visibility before reopening ingress.

## Telegram webhook failures

Open **Telegram → Reload status** in the WebUI. If registration failed (`telegram.webhook.failed`) or a switch could not restore the old receiver (`telegram.transport.restore_failed`), correct [the HTTPS configuration](docs/webui.md#telegram-update-delivery) and apply the mode again. To restore service without ingress, select **Polling** and **Apply mode**.

If **Webhook** is active but messages do not arrive, check public DNS, TLS and the proxy route for `POST /telegram/webhook`. Check status codes only. A 403 can mean the proxy stripped the secret header. A 404 can mean the receiver is inactive. A 503 can mean the inbox is full or intake is switching. For `telegram.inbox.failed`, check free disk space and access to the state volume. Never print request headers, bodies or bot tokens.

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

If a Telegram token appears in historical logs, notify the operator. **Only as an authorized remediation**, revoke it via @BotFather, replace `BOT_TOKEN` in `.env`, and recreate the service from the repository root with `docker compose up -d --build sumire`. See [historical telemetry handling](apps/bot/README.md#operator-verification-and-historical-data).
