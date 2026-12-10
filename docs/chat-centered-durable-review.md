# Chat-centered Durable review ledger

Target: [PR #148](https://github.com/narumiruna/sumire/pull/148).

At review time, the PR was open and matched the expected repository and branch:
`narumiruna/sumire` and `narumi/feat/chat-centered-durable`. At the reviewed head
`6057306`, source changes since the earlier complete diff review were limited to
CI screenshot capture. Repository instructions were unchanged. The review covered
all REST feedback pages and all GraphQL thread and comment pages; none remained.

| Item | Evidence and scope | Severity | Outcome |
| --- | --- | --- | --- |
| [Historical conversation changes when switching tabs](https://github.com/narumiruna/sumire/pull/148#discussion_r4315635702) | Switching tabs could replace historical conversation 6 with persisted selection 7 or fall back to session scope. This broke deep links; the inspected conversation and saved selection must remain separate. | P2: incorrect inspection context; no execution or state mutation. | Addressed in `235465e`. |
| Review receipt and summary | The submitted review and the conversation summary referred to the same finding. Neither contained another technical request. | Informational | No separate code action. Publication of the technical outcome was planned for the linked thread. |

## Validation and publication

The new Tasks regression failed before the patch: expected `view=tasks&conversationId=6`, received `view=tasks&conversationId=7`. After the patch, all 23 focused Durable browser tests passed, including the six new cases. All required root checks passed: formatting, lint, typecheck, 1,736 tests, and build. The full browser suite passed all 182 tests. No test limit or assertion was relaxed.

The fix was published as `fix(admin): preserve inspected conversation across tabs`.
The linked review thread recorded the fix commit and platform resolution. The
review left no deferred items or clarification requests.

Remote CI status must be checked separately; an in-progress check is not a successful check. See [Inspector API and limits](admin-webui.md#inspection-api-and-limits) for the current read contract.
