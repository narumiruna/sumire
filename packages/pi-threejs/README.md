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

The bot injects execution handlers into the [factories](src/index.ts) and explicitly registers the resulting Pi Durable tools. All tools are model-only and sequential. Only `threejs_read_project` is safe to replay. The bot owns authorization, request state, project storage and delivery. The [project runtime](../three-projects/README.md) builds and verifies the files.

| Factory | Tool | Use |
| --- | --- | --- |
| `openCanvasTool` | `threejs_open_canvas` | Call with `{}` before writing files for a new 3D work. Wait for delivery. Do not reopen for edits. |
| `readProjectTool` | `threejs_read_project` | List files or read text from the current live project. Requires a separate grant. |
| `buildProjectTool` | `threejs_build_project` | Build a project or restore a retained final. |
| `unpublishSceneTool` | `threejs_unpublish_scene` | At the creator's request, withdraw the bound canvas or legacy scene with `{}`, or supply its exact `url`. |

[`pi.skills`](package.json) declares the [`create-threejs-project` skill](skills/create-threejs-project/SKILL.md). The [bot loader](../../apps/bot/src/agent/pi-session-factory.ts) uses `threejsSkillsPath` to include its file in `additionalSkillPaths`. Enable it in [**Skills**](../../docs/webui.md#skills) for on-demand guidance. This does not grant tool permissions.

## Live delivery

With live tools enabled, a request to create or edit a 3D work defaults to **public delivery**, including requested photo textures. Pi should not ask for separate publication permission. For a new work, it should open the canvas immediately and wait for confirmed link delivery before creating files. Requests not to publish, private previews and code samples do not use live tools.

Only a published final confirms completion. A local HTML file or browser test does not deliver the project to Telegram. These are model instructions, not a text parser or a new permission grant. Standalone previews still require the creator's confirmation.

After confirmed delivery, `threejs_open_canvas` returns `canvasId`, `url`, `canvasRevision`, `workspacePath`, `status: "published"` and `delivered: true` in the first line of text and in `details`. This confirms delivery, not a build. For edits the bot supplies the selected root in the request prompt.

Any identified human in the original approved group and topic can edit and publish by replying to the original public canvas message or a confirmed linked reply. The existing tool grants still apply. A URL or path never authorizes an edit. Private chats, standalone projects and Telegram withdrawal remain creator-only. An administrator can restore visibility.

Use coding tools to inspect and edit the private files at `/threejs/<canvasId>/`. Preserve unpublished changes. For an older live project with an empty root, [verify and copy the originals once](../../docs/webui.md#canvas-working-files) with explicit creator confirmation.

## Read contract

`threejs_read_project` optionally inspects the current live revision, not the working files. It neither opens a canvas nor grants workspace access. Do not overwrite unpublished work with its results.

| Model input | Effect |
| --- | --- |
| `{}` | List the saved source files, or published files if no source snapshot exists. |
| `{"tree":"source","revision":3,"path":"src/main.js"}` | Read the original module only if revision 3 is still current. |
| `{"tree":"published","revision":3,"path":"index.html"}` | Read the built HTML used by the viewer. |

Success returns the same JSON in text and `details`: `canvasId`, project `revision`, `stage`, `tree`, `projectPath` (null without a snapshot), and either `files` (paths and byte sizes) or `file` (path and content). The optional `revision` checks the current version; it cannot select an old release. Pass `nextOffset` as `offset` with the same revision, tree and path for the next page. Pages contain up to 32 entries or 16 KiB of UTF-8 text. Binary files and text files over 4 MiB can only be listed.

The optional [source snapshot](../../docs/webui.md#enable-project-publishing) contains code, not assets. If the result says `tree: "published"`, do not treat the bundle as original source.

## Build contract

| Model input | Effect |
| --- | --- |
| `{"path":"/threejs/0123456789abcdef0123456789abcdef"}` | Publish the live final (`stage` defaults to `"final"`). |
| `{"path":"/threejs/0123456789abcdef0123456789abcdef","stage":"checkpoint"}` | Publish an intermediate revision on the same live canvas. |
| `{"path":"shrine"}` | Prepare a standalone preview for creator confirmation. |
| `{"previous":true}` | Restore the preceding final, not the working files. Use alone, without checkpoints in the same request. Standalone approval still applies. |

For live builds Pi must pass the exact `workspacePath` or prompt root `/threejs/<canvasId>` as `path`, not a subdirectory. The host still accepts validated legacy relative paths, but resolves them inside the bound canvas, never the chat workspace. Standalone previews use a directory relative to `/workspace`. Paths must be 1–240 characters. The host checks the caller, canvas, revision and limits.

Each live request allows up to two checkpoint attempts, including worker failures, and one successful final. After a successful checkpoint, keep the same path and canvas. The worker rebuilds the project and checks desktop and mobile rendering at each stage. A successful live build makes **all bundled assets public immediately**.

Live success returns `stage`, `published: true`, `revision` and `nextAction` in `details`. For a checkpoint the host must return `remainingCheckpoints` (even zero); the tool reports `continue`. Omit it for a final (`complete`). A third checkpoint attempt returns `isError: true` with `error: "checkpoint_limit"`, `remainingCheckpoints: 0` and `nextAction: "finish_project"` in `details`. A failed final can be corrected and retried.
