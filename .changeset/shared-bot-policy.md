---
"@narumitw/sumire": minor
---

Configure one model, thinking level, and set of permissions for all active Telegram chats. Use the Chats table to approve, pause, resume, or revoke access without changing chat history.

Before upgrading to admin schema v6, drain work and replies and back up all state together. Migration pauses approved chats that would gain permissions or change models. Review the shared settings, select a bot model if none is set, and resume only the intended chats. Older images require their matching pre-upgrade backup.
