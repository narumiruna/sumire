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

For user-facing errors, see [URL failure messages](apps/bot/README.md#url-failure-messages). For a missing interactive project link, check whether the creator received and confirmed the [Three.js project preview](docs/webui.md#threejs-project-publishing). A ZIP or HTML attachment does not confirm publication.

### Three.js preview failures

Find the `build_three_project` call. Match its `pi.tool_call_id` to the `three.worker.stage` logs and spans. Check `operation.outcome`, `three.stage`, the log's `three.duration_ms`, and `error.code`. A `timeout` identifies the last reported stage, not necessarily the cause.

- `source`, `build_vm`, `build`, and `artifact` cover input, VM startup, Vite, and output validation.
- `render_vm`, `render_start`, and `browser` cover the separate preview VM, guest script startup, and Chromium launch.
- For `desktop` and `mobile`, check `_load` for navigation, `_frame` for the first visible WebGL draw, `_idle` for pending requests and frame checks, and `_capture` for the screenshot and context cleanup. Then check `browser_close` and `images` for shutdown and PNG validation.

A failed tool call with no stage can occur before the worker runs. Check permissions and the reply target. Do not infer project ownership from message text. A delivered answer does not prove that a draft exists. After a rollout, verify both screenshots and the stage records on the deployment architecture. Only the creator can approve publication.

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
