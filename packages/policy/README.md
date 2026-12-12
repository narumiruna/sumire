# Sumire Policy

One bot policy supplies the same model, thinking level, and permissions to every allowed Telegram chat. Chat access is a separate decision.

This package depends only on Zod. It does not access storage, credentials, HTTP, Telegram, or React. Keep API response types in `@narumitw/sumire-contracts`.

## Policy and access

- `initialPolicy()` starts with empty lists, `model: null`, and `thinking: "off"`. No chat is approved. Runtime registration of built-in tools and skills is separate.
- `policySchema` is strict. `tools`, `skills`, `servers`, and `models` are the only permission lists. Each accepts up to 512 distinct names. An empty list allows nothing in that category. A skill does not grant tools. MCP calls need both server and tool permission.
- `model` is a `provider/modelId` reference or `null` (no model). `thinking` is a non-null `ThinkingLevel` validated by `thinkingSchema`. `validateReferences(policy)` checks the selected model against `models` and rejects references to disabled providers. The bot checks inventory, thinking support, and credentials separately.
- `effectivePolicy(policy)` returns only `tools`, `skills`, `servers`, `models`, `model`, and `thinking`. It excludes disabled providers' models and never picks a replacement. It takes no chat ID and does not authorize execution.
- `isChatApproved(policy, id)` checks positive private IDs in `privateUsers` and negative group/channel IDs in `groups`. `pausedChatIds` must contain only distinct approved IDs. `isChatAllowed(policy, id)` requires approval and no pause. The bot must also check that the saved policy was applied.
- `providers` stores provider configuration, not credentials. `githubNotifications.allowedUsernames` authorizes mention authors independently of Telegram access.

Only the [admin database migration](../../docs/admin-webui.md#upgrade-to-admin-schema-v6) reads legacy `defaults` and `chats`. Neither is valid in a policy write.

Run checks from the repository root:

```sh
npm run test --workspace @narumitw/sumire-policy
npm run build --workspace @narumitw/sumire-policy
```
