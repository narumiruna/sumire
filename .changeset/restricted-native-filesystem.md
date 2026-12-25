---
"@narumitw/sumire": minor
---

Restrict native `read`, `write`, `edit`, and `just_bash` to the current chat’s `/workspace` and read-only enabled skills under `/skills`, including CodeMode calls. Existing files stay in `.telegramagent/sessions/<chat-id>/native-workspace`. Use relative paths or `/workspace/...` instead of old absolute host paths. `just_bash` can read and write the workspace without file tool grants. Native does not provide VM isolation.

Drain work and replies and back up state and workspaces before upgrading. Roll back only with a matching backup. Older native file tools can access host files as the bot user.
