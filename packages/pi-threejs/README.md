# Sumire Pi Three.js

`@narumitw/sumire-pi-threejs` is a private Pi package for Sumire's [Durable integration](../../apps/bot/src/agent/durable/README.md#3d-scene-binding). It provides tool factories and a bundled skill, not an auto-loaded extension.

## Quick start

With [Node.js 26.15.1 or newer](../../README.md#node-workspaces) and dependencies installed via `npm ci`, run from the repository root:

```sh
npm run build --workspace @narumitw/sumire-pi-threejs
npm test --workspace @narumitw/sumire-pi-threejs
```

The [tool tests](tests/tools.test.ts) exercise the contracts with injected handlers, without Telegram, a project database or a worker.

## Host integration

The bot injects execution handlers into the [factories](src/index.ts) and explicitly registers the resulting Pi Durable tools. All three are model-only, sequential and unsafe to replay. The bot owns authorization, request state, project storage and delivery. The [project runtime](../three-projects/README.md) builds and verifies the files.

| Factory | Tool | Use |
| --- | --- | --- |
| `openCanvasTool` | `threejs_open_canvas` | Call with `{}` before writing files for a new, explicitly requested public work. Wait for delivery. Do not reopen for edits. |
| `buildProjectTool` | `threejs_build_project` | Build a project or restore a retained final. |
| `unpublishSceneTool` | `threejs_unpublish_scene` | At the creator's request, withdraw the bound canvas or legacy scene with `{}`, or supply its exact `url`. |

[`pi.skills`](package.json) declares the [`create-threejs-project` skill](skills/create-threejs-project/SKILL.md). The [bot loader](../../apps/bot/src/agent/pi-session-factory.ts) uses `threejsSkillsPath` to include its file in `additionalSkillPaths`. Enable it in [**Skills**](../../docs/webui.md#skills) for on-demand guidance. This does not grant tool permissions.

## Live delivery

For a new interactive work, the tool descriptions and skill tell Pi to resolve public sharing **before starting work**. If permission for the work or any bundled asset is unclear, Pi should explain who can access the files, ask and wait. Explicit authorization in the initial request or a reply to that question is sufficient for the stated scope. Pi should open the canvas immediately and wait for confirmed link delivery before creating files.

Only a published final confirms completion. A local HTML file or browser test does not deliver the project to Telegram. These are model instructions, not a text parser or a new permission grant. Standalone previews still require the creator's confirmation.

## Build contract

| Model input | Effect |
| --- | --- |
| `{"path":"shrine"}` or `{"path":"shrine","stage":"final"}` | Publish the live final or prepare a standalone preview for creator confirmation. |
| `{"path":"shrine","stage":"checkpoint"}` | Publish an intermediate revision on an authorized Live Canvas only. |
| `{"previous":true}` | Explicit rollback to the preceding final, even from a checkpoint. Use alone, without checkpoints in the same request. Standalone approval still applies. |

Use a workspace-relative project directory (1–240 characters). The host supplies the owner, canvas, revision and limits. Each live request allows up to two checkpoint attempts, including worker failures, and one successful final. After a successful checkpoint, keep the same path and canvas. The worker rebuilds the project and checks desktop and mobile rendering at each stage. A successful live build makes **all bundled assets public immediately**.

Live success returns `stage`, `published: true`, `revision` and `nextAction` in `details`. For a checkpoint the host must return `remainingCheckpoints` (even zero); the tool reports `continue`. Omit it for a final (`complete`). A third checkpoint attempt returns `isError: true` with `error: "checkpoint_limit"`, `remainingCheckpoints: 0` and `nextAction: "finish_project"` in `details`. A failed final can be corrected and retried.
