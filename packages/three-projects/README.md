# Three.js project runtime

This private workspace builds, previews, and serves Three.js projects. It does not depend on the Telegram bot or manage approvals.

The bot selects the [private canvas root](../../docs/webui.md#canvas-working-files) for live builds or a chat workspace directory for standalone builds. A live build normally uses `.` within that root. The worker validates relative paths with `projectComponents(path)` and opens each directory inside the selected workspace when it takes the source snapshot.

## Quick start

From the repository root, install the root workspace dependencies with `npm ci`. Then run:

```sh
npm run build --workspace @narumitw/sumire-three-projects
npm test --workspace @narumitw/sumire-three-projects
```

The tests start a local read-only display server and check that it serves only verified, active revision files. They need no Telegram account or guest images.

For live builds with project reads enabled, `ThreeProjectWorker.build` can return an optional `source` snapshot from the same input as the verified build. It includes the project directory, `index.html` and code under `src/`, not assets. If the code exceeds 1 MiB or is not UTF-8 text, the build proceeds without a snapshot. Only `files` are public build output. The bot owns [snapshot access and retention](../../docs/webui.md#enable-project-publishing).

## Download the public HTML

`GET` or `HEAD` on `/three/<canvasId>/download` (canvas) or `/download` (standalone host) selects the active public `index.html`. The response is an attachment. The downloaded HTML uses a `<base>` URL and a content security policy scoped to that revision. Public assets support credential-free cross-origin requests so a browser can load them from a saved file. The download does not include the assets or a private source snapshot.

## Project budget

`THREE_PROJECT_MAX_MIB` sets a per-project limit in MiB. The source snapshot and the built artifact each get the full budget, not a share of it. The default is 128 MiB each. Each tree can contain up to 384 files. The two preview PNGs still share a separate 4 MiB limit.

Set the value in the root `.env` or the non-secret GitHub Actions variable of the same name. Use a decimal integer from 24 to 512, without signs or leading zeros. Omit the variable to use the default. Invalid values stop startup. The minimum keeps existing 24 MiB releases readable. Do not lower the budget below the largest stored artifact: validation also applies when opening a draft or serving a release.

Recreate `sumire`, `three-projects` and, on native, `three-worker` together so they use the same budget. This is an admission limit, not a Three.js or browser guarantee. Larger projects still need enough host memory, storage, browser resources and time for both previews. See [worker sizing](./resources/README.md#isolation).

## Documentation

- [Worker packaging and offline WebGL smoke test](./resources/README.md)
- [Enable and operate Sumire project publishing](../../docs/webui.md#threejs-project-publishing)

The bot owns Telegram permissions and publication state. This package verifies manifests and files and bounds concurrent transfers. Canvas builds use the original canvas path and an opaque-origin sandbox. The standalone display service refuses revisions marked `canvas-only`. Build and render use an offline Docker worker on native or separate guests on QEMU. Only QEMU needs the optional Gondolin SDK.
