# workerd chat experiment and migration plan

The experiment runs one Pi Durable `Harness` per synthetic Telegram chat in self-hosted [workerd](https://github.com/cloudflare/workerd). Use it to check whether a chat can resume work after its process dies, without another incoming message. The production bot still uses Node.js, Telegram polling by default or an optional webhook, and its existing SQLite files. The experiment does not start the bot, copy its data or change its configuration.

## Run the experiment

Use Node.js 26.15.1 or newer and Docker with Compose, Linux containers and a local engine that can mount the system temporary directory. From the repository root:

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

A passing run checks independent positive and negative chat IDs, a reply fork from an earlier answer, duplicate submissions, a busy conversation and targeted cancellation. It then disconnects the observer and sends `SIGKILL` to **only the test agent** mid-answer. The runner replaces that container and checks that a new one is running with the same state volume. The host stays up and must see the next completion request before it contacts the chat. The six completed tool calls must stay at six. A repeated model request is expected; this does not prove exactly-once execution of arbitrary tools.

The runner removes its own containers, volume and temporary files on normal completion or test failure. If the runner itself is killed, use `docker compose ls -a` to identify the exact `sumire-probe-…` project. Check its config path and remove only that project's resources and private temporary directory. Never use the root bot project for cleanup.

## Boundaries

- The router accepts authenticated `POST /chats/<id>` requests with JSON bodies up to 8 KiB. `submit` takes `text` and `requestId`. Reusing that ID with different text returns 409. `cancel` and `fork` refer to a prior input by `requestId`. Commands default to the root conversation; a fork returns a new `conversation` number scoped to that chat. Each fork request creates a branch. Do not automatically retry forks.
- `submit` streams newline-delimited JSON. Partial text is a snapshot, not a delta or a delivery receipt. Only the submitted input's settled answer supplies the final text and checkpoint. Closing the stream does not cancel the turn. New input to a busy conversation returns 409 instead of entering the production bot's queue.
- The host supplies a scripted Chat Completions endpoint, not a live model. Pi schedules the actual tool call. The only tool validates steps with Sumire's progress schema and validator. It cannot modify chat progress, execute commands, read bot files or invoke MCP. The host caps request bodies at 64 KiB. Test controls require loopback.
- The runner generates a fresh shared credential for each project. This authenticates the two test peers, not individual chat permissions. The [Cap'n Proto configuration](../apps/agent-worker/config.capnp) restricts Worker outbound requests to the fixture host and stores SQLite on a dedicated volume. This is a single-process test, not a cluster or a sandbox for untrusted code.

## Production migration gates

Do not point a production bot at this fixture. A separate migration needs all of the following:

1. **Transport and policy.** Keep Telegram update delivery, addressing, permissions, model selection and delivery in the bot. Replace the fixture client with an authenticated adapter. Recheck the current chat, tool and credential policy at execution, including after recovery. Keep Gondolin, stdio MCP, Chromium and native media processes on the host.
2. **Session parity.** Verify main, reply and article routing, context, streaming, cancellation, scheduled work, CodeMode, attachments and pending delivery acknowledgements against the existing [bot contracts](../apps/bot/src/agent/durable/README.md). Test failures before and after external side effects. Never automatically repeat interrupted unsafe operations.
3. **Data and rollback.** On staging, drain work and deliveries, back up consistent state and rehearse a per-chat migration with only one writer. Compare history, checkpoints and pending work. Rehearse restoring the matching image and backup before accepting new effects. Reconcile any later deliveries or mutations before rollback. Do not mount existing `session.sqlite` files as Durable Object storage.
4. **Operator acceptance.** Validate Telegram delivery and actual model credentials on staging. Measure latency, memory, disk use and recovery under load before deciding whether to switch. The probe does not establish production readiness or performance improvements.
