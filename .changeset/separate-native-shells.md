---
"@narumitw/sumire": minor
---

Restore Pi’s host `bash` on the native backend as a separate, opt-in tool. Existing `native_bash` grants become `just_bash`, not host `bash`. Rename the native file permissions to `read`, `write`, and `edit`. QEMU and native keep separate grants. If the tool list is full, the bot starts and retries the remaining grants on a later startup.

Telegram `/bash` now uses host `bash`. Disable the slash command before granting `bash` if only Pi should run host commands.
