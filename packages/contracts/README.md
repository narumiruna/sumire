# Sumire Contracts

Shared management API data types for the bot and administration frontend: Snapshot, Inventory, Chat, AuditEntry, ImportReport, and runtime configuration entries/mutations/responses. Runtime configuration responses include secret metadata only; variable values are non-confidential.

Authenticated `GET /api/chats` returns `Chat[]` with only `id`, `name`, and `type`. Search, exact ID lookup, and pagination operate on directory metadata, not approvals. Use `Snapshot.policy` for access and the shared bot settings, even for approved IDs missing from the directory. See the [management API limits](../../docs/admin-webui.md#current-api-limits).

Policy types and policy validation belong to `@narumitw/sumire-policy`. This package imports policy types only. It does not provide an HTTP client, database access, or UI components.

## 3D scenes

Import scene types and validators from `@narumitw/sumire-contracts/three-scenes`. The root entry point remains type-only. Use `threeSceneSpecSchema` to validate the public scene payload. The schema accepts only the declared camera, light, and primitive fields. It limits a scene to 128 objects and 32 KiB of UTF-8 JSON. Rotation values are in radians. Use `threeSceneUrl` with the configured origin to construct a share link. Administrator list and visibility contracts contain no scene payloads or creator information.

## MCP observations

`Inventory.mcp[].observation` is optional. A missing field means Unknown, not successful discovery or zero tools. Existing `connection` and `tools` fields remain available for older clients.

| State | Fields and meaning |
| --- | --- |
| `untested` | No current observation. |
| `checking` | Saved `revision` and Unix-millisecond `startedAt`. |
| `succeeded` | Saved `revision` and Unix-millisecond `completedAt`; `tools` contains published names after exposure/safety limits and can be empty. |
| `failed` | Saved `revision`, `completedAt`, and a fixed `reason`: `transport`, `listing`, `timeout`, or `cancelled`. No raw endpoint or upstream diagnostic is included. |

Observations are memory-only and bound to the saved/applied configuration and authorization epoch. Apply, configuration invalidation, and restart remove them. A connection result is neither execution permission nor current service health. Discovery registers names without granting tool or server permission. The frontend shows a count only for current successful observations.

Run checks from the repository root:

```sh
npm run test --workspace @narumitw/sumire-contracts
npm run build --workspace @narumitw/sumire-contracts
```
