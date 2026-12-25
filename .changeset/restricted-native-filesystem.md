---
"@narumitw/sumire": minor
---

Restrict native `read`, `write`, `edit`, and `bash` to the current chat’s `/workspace` and read-only enabled skills under `/skills`, including CodeMode calls. Existing files stay in `.telegramagent/sessions/<chat-id>/native-workspace`. Use relative paths or `/workspace/...` instead of old absolute host paths. Permissions are unchanged: `native_bash` can still read and write the workspace without file tool grants. Native does not provide VM isolation.

Drain work and replies and back up state and workspaces before upgrading. Before rolling back, disable all four native permissions and verify the change was applied. Older native file tools can access host files as the bot user.
