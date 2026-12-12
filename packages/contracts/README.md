# Sumire Contracts

Shared management API data types for the bot and administration frontend: Snapshot, Inventory, Chat, AuditEntry, ImportReport, and runtime configuration entries/mutations/responses. Runtime configuration responses include secret metadata only; variable values are non-confidential.

Authenticated `GET /api/chats` returns `Chat[]` with only `id`, `name`, and `type`. Search, exact ID lookup, and pagination operate on directory metadata, not approvals. Use `Snapshot.policy` for access and the shared bot settings, even for approved IDs missing from the directory. See the [management API limits](../../docs/admin-webui.md#current-api-limits).

Policy types and policy validation belong to `@narumitw/sumire-policy`. This package imports policy types only. It does not provide an HTTP client, database access, or UI components.

## 3D scenes

Import scene types and validators from `@narumitw/sumire-contracts/three-scenes`. Use [`threeSceneSpecSchema`](src/three-scenes.ts) to validate public scene payloads. Rotation values are in radians. Construct share links with `threeSceneUrl` and the configured origin, not a URL or Host header supplied by the client.

## MCP observations

`Inventory.mcp[].observation` is optional. A missing field means Unknown, not successful discovery or zero tools. Existing `connection` and `tools` fields remain available for older clients.

Observations are memory-only and bound to the saved/applied configuration and authorization epoch. Apply, configuration invalidation, and restart remove them. A connection result is neither execution permission nor current service health. Discovery registers names without granting tool or server permission. The frontend shows a count only for current successful observations.

Run checks from the repository root:

```sh
npm run test --workspace @narumitw/sumire-contracts
npm run build --workspace @narumitw/sumire-contracts
```
