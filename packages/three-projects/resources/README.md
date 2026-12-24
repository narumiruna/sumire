# Three.js worker packaging

The QEMU bot image contains two local Gondolin images for this worker. The native image omits both. The worker starts a new offline QEMU guest for each phase and destroys it before returning or starting the next phase. It runs one job at a time.

1. The build guest gets a read-only copy of `index.html`, `src/`, and optional `public/`. Use external JavaScript or TypeScript modules, CSS, relative assets, and the supplied `three` package and its addons. Put runtime assets such as GLB files and textures in `public/`. The worker does not pass workspace environment variables. The guest does not install packages or load project build configuration. `build-dependency-lock.mjs` selects the Vite and Three.js dependency closure from the root npm lock; other Sumire packages do not enter the guest.
2. The render guest gets a separate read-only mount of the validated artifact only. It serves those files from guest loopback under `/v/1/` with the display service's Content Security Policy. Each viewport needs a draw to a visible WebGL canvas. The guest returns PNGs, not browser logs or arbitrary files. Chrome Headless Shell and its glibc libraries come from the locked Playwright download; ANGLE uses SwiftShader. The renderer does not promise WebGPU or support for browser workers.

The preview checks the current framebuffer on a draw. It skips repeated checks on an offscreen target until the binding can change. After a slow visible draw, it defers recurring animation callbacks in proportion to frame cost. It lets new callbacks and completed resources trigger work. After tracked requests finish, the first settling pass lets queued application callbacks run for one frame. This lets a slow loading screen give way to the next draw. Throttling resumes before the next frame. Static scenes do not need an animation callback. The renderer checks for a stable request set across successive frames. Both the loading screen and the draw after assets load must fit the original 120-second frame budget. The renderer checks page state, pauses animation, captures the PNG and checks again. A changed request set during capture fails the preview. The published files are unchanged. The host accepts only ordered stage markers from the render guest. It does not log browser output or page data. See [Three.js preview failures](../../../TROUBLESHOOTING.md#threejs-preview-failures).

See the [worker limits](../src/types.ts) for caps, per-phase deadlines, and viewport sizes. Nothing in these guests can approve or publish a project.

## Build dependencies

The lockfile generator currently requires a flat Vite and Three.js dependency
tree. Vite 8.4.2 introduces a nested dependency in the root lockfile that the
generator cannot stage. Before updating Vite, verify the guest dependency
install from the repository root:

```sh
docker build --target three-build-dependencies .
```

CI runs this stage separately from the production application import check.

## Offline smoke test

From the repo root, build and run the worker fixture on a Linux Docker host with QEMU support. The run uses no Telegram account or production volume. The image build needs access to the package and browser repositories; the fixture does not need network access.

```sh
docker build -t sumire:three-worker-check .
scratch=$(mktemp -d)
evidence="$scratch/evidence"
mkdir -m 0777 "$evidence"
docker run --rm --network none --entrypoint node \
  --mount "type=bind,source=$evidence,target=/evidence" \
  sumire:three-worker-check /app/packages/three-projects/scripts/check-three-project-worker.mjs /evidence --runs=3
printf '%s\n' "$evidence"
```

The command runs each positive fixture three times, then checks a synchronous single draw, a throttled loop that replaces its loading screen without a network request, invalid source paths, unsupported imports, missing assets, blocked requests, cancellation and a context that never draws. The two positive fixtures use TypeScript, a GLB model, a PNG texture, a custom shader and postprocessing. One animates 5,400 separate meshes. The other displays a magenta loading frame before requesting its model and texture. A screenshot of the loading frame fails.

Check the exit status and the `PASS` lines, including build, preview and cleanup times. The limits are 60 seconds for the build and 270 seconds for **both** views together. The test decodes desktop (640×420) and mobile (320×480) PNGs, checks the orange center and blue corner, and prints the manifest SHA-256. The evidence directory contains only synthetic builds and images. Do not mount a bot volume, credentials or project data.

For one iteration omit `--runs=3`. To isolate one positive workload, add `--positive-only --fixture=heavy` or `--positive-only --fixture=delayed`. Use the same CPU architecture and avoid concurrent workloads for comparisons. The smoke test does not deploy or publish a project.

For a development comparison with an existing matching image, keep the locked dependencies and both guest images identical. Run `npm run build --workspace packages/three-projects`. In the disposable, network-disabled container, mount the compiled package, the smoke script and the renderer read-only. Before the render command, copy only the new `render.mjs` to `/opt/worker/render.mjs` in the guest's temporary copy-on-write filesystem. Record the image, commit, architecture and this substitution with the results. This checks the new code, not the packaging of a fresh deployment image.
