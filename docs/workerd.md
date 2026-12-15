# Self-hosted workerd chat runtime

Run the [root Compose project](../compose.yaml) once per installation. **Before upgrading**, follow the [maintenance, backup and rollback procedure](pi-durable-native-upgrade.md#operator-procedure). Starting the new bot can migrate data and resume external work. Never run both versions on one installation.

```mermaid
flowchart LR
  T[Telegram / WebUI / scheduler] <--> N[Node.js sumire]
  N <-->|Authenticated private HTTP| W[workerd agent]
  W --> A[Chat A Durable Object + Harness]
  W --> B[Chat B Durable Object + Harness]
  A --> SA[(A SQLite)]
  B --> SB[(B SQLite)]
  N --> H[(Admin, authorizations, files, reply indexes)]
  N --> E[Providers, QuickJS, Gondolin, MCP, media]
```

## Who owns a turn

- Node verifies the chat and prepares input. The [session registry](../apps/bot/src/agent/session-registry.ts) routes main, reply, correction, article and scheduled submissions through the same remote interface. The Host keeps provider URLs, credentials and request headers. It performs one model generation per authorized RPC, not another agent loop.
- The [production entry point](../apps/agent-worker/src/agent.ts) maps the signed decimal Telegram chat ID to one SQLite-backed Durable Object. Do not change the namespace key `sumire-chat-v1` or run multiple writers. Pi Durable owns scheduling, retries, compaction, history, forks, checkpoints, tool tasks, CodeMode journals and the outbox. It resumes with Alarms. SQLite lives on the local `agent-state` volume, not a networked bucket.
- The [bridge](../apps/bot/src/agent/bridge/) sends prompt and correction observers only turn and tool activity and successful `update_progress` results. It omits transcript entries, tool arguments and other tool results. This keeps inline images out of observation frames without changing the input sent to the model.
- The exact native submission's `settled.answer` determines answer ownership. Only Node delivers and acknowledges a response. Disconnecting drops an observer; it does not withdraw work. Only a pre-dispatch instance mismatch permits reconnecting and repeating a call. Never assume an unconfirmed submission, Telegram delivery or tool commit failed.
- Node executes allowed tools. Workerd retains the transaction and applies bounded tool callbacks to its own records. QuickJS runs on Node; Pi controls the script deadline, child calls, journal and commits. Unsafe tasks have a persistent host claim before execution. Interrupted unsafe calls are not automatically repeated. This does not guarantee exactly-once effects for a new model call or a lost Telegram receipt. See [routing and delivery](../apps/bot/src/agent/durable/README.md#session-routing).

## Service and work authorization

The [production configuration](../apps/agent-worker/agent.capnp) has one outbound destination, `sumire:8788`. Both peers require the per-installation Bearer credential for RPC; `agent:8787/ready` also requires it. The services trust one another and the Docker host. The internal network is not an encrypted transport, a multi-tenant sandbox or protection from a compromised peer. Never publish the RPC ports, dump their bodies or expose the credential to a model.

A live host owner is required in addition to the token. Node issues one-use input IDs bound to the selected conversation and input digest. A pending correction must match an authorized target message. Before resumption or execution the Worker identifies the live native conversation and placed requests. The Host checks the current owner, policy epoch, model selection, grants and relevant tool generation. Unknown, revoked or unbound work fails closed. An Alarm cannot issue a grant. A host restart reattaches a new owner only after startup verification. Missing provider credentials defer affected chats until the operator restores access and restarts.

Limits include 64 MiB per RPC body or stream, 4 MiB per model event and 8 MiB per session frame. Session observations expire after 30 minutes. Each chat allows up to 64 concurrent session observers and 64 active tool invocations. The Host accepts up to 256 connections. Existing file, model and tool limits also apply. Restarting during a model request consumes an attempt. A depleted retry budget can leave an unanswered input. There is no automatic Node fallback.

## All-chat migration

1. Stop the previous owner and verify a consistent backup, including WAL files. Keep the original `state` volume, matching configuration, token volume and old image. Start with an empty `agent-state` on the first upgrade only. Never mount Node's `session.sqlite` as a Durable Object database.
2. Node locks the host chat inventory before opening sessions. It opens original SQLite sources read-only and checks SQLite integrity, Pi schema **3**, counters, document versions, `sumire.session` **2**, and both main and active conversations. Older formats must first pass their matching upgrade procedure on a copy. Do not delete records to bypass a check.
3. Each chat receives a migration identity before transfer. The Worker imports ordered rows, including tasks, submissions, entries and document revisions, in resumable 128 KiB packets. The cursor commits with each packet. Pi reopens the result. The Worker checks the complete ordered SHA-256 digest before issuing a seal. Keep the Node `durable/agent-state.json` receipt and `durable/authorizations.sqlite` with their chat. An interrupted transfer continues from the last confirmed Worker cursor, not an inferred file offset.
4. On every start the peers check identities and seals. Node verifies pending grants and generated image receipts before admitting new work. Earlier pending grants come only from the original Node snapshot. Epoch changes cancel stale work before it can resume. Reply indexes, schedules, media and workspaces remain in their existing Node volumes. If a chat fails, polling, scheduling and recovery do not start. Inspect both sides, not just the health endpoint. Restore a matching set or repair forward; never manufacture a seal or delete one side. A coordinated rollback of all records cannot be detected without an independent backup inventory.
5. `/reset` records a reset intent, deletes the target object's storage, then clears its local session artifacts. An interrupted reset finishes at startup. It never imports an old copy of that chat as a replacement.

[Large Pi JSON cells](../apps/agent-worker/src/large-rows.ts) over 1 MiB use checked chunks in the same SQLite transaction, with cleanup on update and delete. Limits: 48 MiB per logical JSON cell and 50 MiB per encoded migration row. Indexed fields must still fit the SQLite row limit. Retest the wrapper's column order, insert forms, cleanup and integrity checks before changing Pi versions. Local storage is not replicated. Retaining the legacy snapshots and backup images needs extra disk space.

## Offline checks

Use Node.js 26+, Docker Compose, Linux containers and an engine that can mount the system temporary directory. From the repository root:

```sh
npm ci
npm run build:packages
npm test --workspace apps/agent-worker
npm test --workspace apps/bot -- workerd-
npm run smoke --workspace apps/agent-worker
node --import tsx apps/agent-worker/tests/migration-smoke.mjs
npm run rehearsal --workspace apps/agent-worker
```

The fixture smoke pulls the pinned images before the migration smoke. The [rehearsal](../apps/agent-worker/rehearsal.mjs) uses the production Worker bundle, compiled Node application modules, the actual registry and a local Chat Completions provider. It replaces Telegram network I/O and a counted external tool. It uses a temporary private network and disposable volumes, not live data. The separate [deployment checks](pi-durable-native-upgrade.md#isolated-deployment-checks) verify image startup, generated credentials and rollback. No external model or Telegram account is needed.

By default the rehearsal uses the current image's local SQLite adapter for seed, comparison and restore. To compare against the actual pre-migration build, use its trusted immutable `runtime-application` image ID. For example, in a checkout containing this revision:

```sh
set -o pipefail
previous=$(git archive c215fd3fa69d3a8b5599c6de666099403adfd73c | docker build --quiet --target runtime-application -)
npm run rehearsal --workspace apps/agent-worker -- "$previous"
```

The adapter is a test baseline only. The production startup always requires workerd. The rehearsal kills Node after settlement before acknowledgement. It also kills the Worker during a provider response after a counted effect. An Alarm must resume the authorized turn without another request and must not repeat the effect. After revocation, the host must refuse recovery without another provider call. Rollback uses a separate copy of the stopped legacy snapshot. The rehearsal does not start live polling, test paid providers or authorize deployment.

Compare workload latency, Node RSS, agent container memory, state size and recovery times across repeated runs. Node RSS and Docker memory accounting differ; neither is a total-system peak. Recovery measurements start after fixture initialization or Worker restart, not at the beginning of an outage. Do not assume workerd reduces RAM or disk usage. Include caches, VM and browser memory and rollback archives when sizing the host.

## Separate protocol experiment

Use Node.js 26 or newer and Docker with Compose, Linux containers and a local engine that can mount the system temporary directory. From the repository root:

```sh
npm ci
npm test --workspace apps/agent-worker
npm run smoke --workspace apps/agent-worker
```

The unit tests use loopback. The smoke command builds both bundles, then starts [two Compose services](../apps/agent-worker/compose.yaml) in a temporary project. The first run needs registry access for the pinned images. The running services have no public ports or external network access. No Cloudflare account, `.env`, Telegram token or model key is needed.

```mermaid
sequenceDiagram
    participant Host as Node.js test host
    participant Router as workerd router
    participant Chat as Chat Durable Object
    participant DB as Object SQLite
    Host->>Router: Submit chat ID, request ID and text
    Router->>Chat: Dispatch by chat ID
    Chat->>DB: Arm recovery and admit input
    Chat->>Host: Pi requests a completion
    Host-->>Chat: Request check_progress
    Chat->>Host: Validate steps
    Host-->>Chat: Tool result
    Chat->>DB: Commit result
    Chat->>Host: Request final completion
    Chat-->>Host: Stream partial text
    Note over Chat: Kill and restart workerd
    DB-->>Chat: Alarm wakes the chat
    Chat->>Host: Resume interrupted completion
    Host->>Router: Reattach with the same input
    Chat-->>Host: Settled answer and checkpoint
```

A passing run checks independent positive and negative chat IDs, a reply fork from an earlier answer, duplicate submissions, a busy conversation and targeted cancellation. It then disconnects the observer and sends `SIGKILL` to **only the test agent** mid-answer. After restart the host must see the next completion request before it contacts the chat. The six completed tool calls must stay at six. A repeated model request is expected; this does not prove exactly-once execution of arbitrary tools.

The runner removes its own containers, volume and temporary files on normal completion or test failure. If the runner itself is killed, use `docker compose ls -a` to identify the exact `sumire-probe-…` project. Check its config path and remove only that project's resources and private temporary directory. Never use the root bot project for cleanup.

### Fixture boundaries

- The router accepts authenticated `POST /chats/<id>` requests with JSON bodies up to 8 KiB. `submit` takes `text` and `requestId`. Reusing that ID with different text returns 409. `cancel` and `fork` refer to a prior input by `requestId`. Commands default to the root conversation; a fork returns a new `conversation` number scoped to that chat. Each fork request creates a branch. Do not automatically retry forks.
- `submit` streams newline-delimited JSON. Partial text is a snapshot, not a delta or a delivery receipt. Only the submitted input's settled answer supplies the final text and checkpoint. Closing the stream does not cancel the turn. New input to a busy conversation returns 409 instead of entering the production bot's queue.
- The host supplies a scripted Chat Completions endpoint, not a live model. Pi schedules the actual tool call. The only tool validates steps with Sumire's progress schema and validator. It cannot modify chat progress, execute commands, read bot files or invoke MCP. The host caps request bodies at 64 KiB. Test controls require loopback.
- The runner generates a fresh shared credential for each project. This authenticates the two test peers, not individual chat permissions. The [Cap'n Proto configuration](../apps/agent-worker/config.capnp) restricts Worker outbound requests to the fixture host and stores SQLite on a dedicated volume. This is a single-process test, not a cluster or a sandbox for untrusted code.
