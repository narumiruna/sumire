# Sumire Policy

One bot policy supplies the same model, thinking level, and permissions to every allowed Telegram chat. Chat access is a separate decision.

This package depends only on Zod. It does not access storage, credentials, HTTP, Telegram, or React. Keep API response types in `@narumitw/sumire-contracts`.

## Policy and access

See the [policy schema and helpers](src/index.ts) for defaults, validation, and return values. A computed policy or allowed chat does not by itself authorize execution. The bot must check the applied revision, inventory, thinking support, and credentials. A skill does not grant tools, and MCP calls need both server and tool permission.

`slashCommands` stores the shared pause and selected command IDs. The pause does not change the selection. Neither setting edits `tools`. Telegram owns command handling and [additional access checks](../../docs/webui.md#slash-commands).

`providers` stores configuration, not credentials. `githubNotifications.allowedUsernames` is separate from Telegram chat access.

Only the [admin database migration](../../docs/webui.md#upgrade-to-admin-schema-v6) reads legacy `defaults` and `chats`. Neither is valid in a policy write.

Run checks from the repository root:

```sh
npm run test --workspace @narumitw/sumire-policy
npm run build --workspace @narumitw/sumire-policy
```
