# Chat management mobile redesign

The chat directory follows the supplied mobile reference.

## Visual validation

Responsive layouts were checked in Chromium using synthetic, intercepted API
responses. No production chat data, screenshots or image attachments are included
in this pull request.

## Interaction and safety

- An enabled badge reports saved access, not a verified model response.
- Compact action surfaces retain 44px button hit boxes; keyboard menus, native
  modified-link navigation, directory focus/scroll restoration and hidden-section
  cleanup remain covered by browser tests.

## Verification

```sh
npm run format:check
npm run lint
npm run typecheck
npm run build
npm test --workspaces --if-present -- --maxWorkers=2 --testTimeout=20000
npm run test:browser --workspace @narumitw/sumire-admin -- tests/chat-cards.spec.ts --workers=2
```

All 3,270 workspace unit tests passed with bounded concurrency and a 20s per-test
limit. The default 5s test limit timed out on unrelated filesystem-heavy bot tests
in this environment; no backend timeout policy or test assertions were changed.

Browser regression suites ran in groups covering directory, access, and workspace
state; settings; keyboard navigation; usability; and responsive layouts. One
unbounded full-suite run exceeded the environment's 15-minute execution limit,
so that run did not establish a full-suite pass. Stale layout assertions found in
that run were updated and retested in the focused groups.
