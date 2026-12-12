# Scheduled tasks

## Scope and interface

Use the administration **Schedule** page (`?section=Schedule`) to add, delete, pause, and
resume scheduled **user messages**. Tasks are not shell commands and do not use a second
agent loop. The bot delivers replies to the selected Telegram chat through the existing
delivery and recovery paths. This feature does not add deployment, automatic task creation,
a Telegram scheduling command, or an agent-facing tool to change schedules.

Expand **How scheduled tasks run** for timing, delivery, pause, and delete behavior.

Navigation keeps an unfinished draft in memory. Use the existing pending-editor bar to
return to it. The draft does not persist through expiry, sign-out, or reload.

Creating a task requires:

- **Task (user message)**: nonblank text, at most 8,000 UTF-16 code units.
- **Target chat**: an existing, approved, unpaused chat in the applied policy. The selector uses saved
  access, not an unsaved policy draft. If the selected chat loses access while the editor is
  open, the selector and preview switch to the first remaining allowed chat. Creating a task
  does not grant chat or tool access.
- **First execution**: a future date and time in this browser's time zone. The editor previews
  the actual UTC offset and destination before submission. It rejects invalid dates and
  nonexistent spring-forward times. For an ambiguous fall-back hour, JavaScript selects the
  earlier instant; the preview shows its offset.
- **Repeat**: once, every hour, every 24 hours, or every 7 days. Recurrence uses a fixed
  elapsed-time interval, **not cron or a fixed local clock time**. After a daylight saving time
  (DST) change, a 24-hour recurrence can move by one local clock hour.

## Execution and lifecycle

No new environment variables or service are required. Keep one storage owner.

Execution requires an applied policy and a destination that is still approved and not paused. The task uses the current bot model, thinking level, and permissions, subject to scheduled-run restrictions. Saving a task does not pin an older model or grant access. Pausing a schedule and pausing chat access are separate actions.

A planned time does not guarantee when a task runs or when a reply arrives. The bot submits scheduled text as a user message, even if it looks like a command. It does not assign the message a Telegram sender identity.

- **Once**: a successful reply completes the schedule. An overdue task not previously claimed runs once when the bot returns.
- **Repeating**: missed intervals do not replay in a burst.
- **Pause** and **Delete** do not cancel dispatched work. Delete is irreversible and does not erase the transcript.
- **Resume** an overdue one-time task only if you want it to run immediately. A repeating task resumes at its next future interval.

A successful status means a model answer was delivered, **not** that every requested external action succeeded. Interrupted tools and Telegram sends retain their existing replay and ambiguous-delivery limitations; this feature does not promise exactly-once execution or delivery.

## Failure and restart safety

The dispatcher claims each attempt durably **before** external I/O. It records a unique run
receipt and increments the revision. On failure, it pauses the schedule instead of
resubmitting a message that may have had side effects.

- If a one-time attempt fails, it cannot be resumed. Inspect the chat and any external
  effects, then explicitly create a replacement if needed.
- If a repeating schedule fails, it can be resumed for the next future interval, not to
  retry the failed attempt.
- If the database cannot record a result, the dispatcher keeps the receipt and result in
  memory. It retries only the database write before claiming more work. It never reruns the
  task to record its result.

Shutdown stops the dispatcher first. The scheduling layer does not wait for or abort a model;
the existing registry shutdown preserves admitted work. Stopped callbacks do not write to
AdminStore after it may have closed.

At startup, abandoned `running` receipts become **paused / outcome unknown** and cannot be
resumed. The scheduler never resubmits them. A crash between claim and durable admission can
leave an attempt unexecuted but still marked unknown. Inspect the target chat before
scheduling a replacement: Pi can independently recover an already-admitted turn or its unsent
answer through the normal outbox. Manual review avoids unsafe replay. Recovered deliveries do
not rewrite the scheduler's historical failed or unknown result.

## API and storage bounds

`repeatMinutes` is `null`, `60`, `1440`, or `10080`. `requestId` is a UUID reused for an unchanged creation retry. While the record exists, an identical retry returns that task rather than creating another; changed content or actor under the same key conflicts. The key is not an unbounded tombstone store after deletion. Normal stale mutation revisions return 409; refresh before acting again. The browser does not automatically retry writes and reuses the unchanged creation key after an ambiguous network failure.

At most **100 tasks**, including completed entries, are retained; delete old entries to release space. The bounded list refreshes every five seconds only while the page is active and the document visible. The task payload is private persisted user content, like a chat transcript; do not put credentials in tasks. Audit values and new scheduler logs contain operation/receipt identifiers and outcomes, never task text or raw upstream exceptions.

## Verification boundaries

The Durable recovery test uses SQLite and a loopback-only synthetic model. Browser tests intercept the API.

Keep the feedback launcher clear of the navigation rail without changing its mobile placement.

Local verification results:

- Root formatting, lint, type checking, and production build passed.
- The selected browser regression run passed **71 tests** across scheduling, reading-first
  layout, localization, usability, and navigation and discard flows.
- All **4,249 distinct workspace unit cases** passed across multiple runs, **not in a single
  clean default run**. Capacity tests timed out in the default five-second run. A four-worker
  run with a 30-second timeout passed 4,248 cases and hit `ECONNRESET` in the existing
  `issue-mcp.test.ts` capacity scenario. That complete file then passed **18/18** in isolation
  with one worker. No test timeout, network behavior, or unrelated test implementation was
  changed to hide these results.

Browser screenshots remain local under `/tmp`; they are neither committed nor attached to the PR. Tests do not call a real model, create real Telegram schedules, or verify production uptime, delivery timing, quota, or remote deployment.
