# Three.js worker packaging

The bot snapshots only `index.html`, `src/`, and optional `public/` from the selected private canvas root (live) or chat workspace directory (standalone). It admits one job at a time. It validates build artifacts before rendering and checks both returned PNGs. The worker does not publish. For a live canvas the bot publishes after both render checks and a final authorization check.

1. Build: use external JavaScript or TypeScript modules, CSS, relative assets, and the supplied `three` package and its addons. Put GLB or glTF files, their buffers and textures in `public/`. The worker does not install packages or load project build configuration. `build-dependency-lock.mjs` selects Vite and Three.js from the root npm lock.
2. Render: only the validated artifact enters the render phase. The renderer serves it from loopback under `/v/1/` with the canvas sandbox policy and credential-free CORS for local assets. Each viewport needs a visible WebGL draw. The locked Playwright Chromium headless shell uses ANGLE with SwiftShader. WebGPU and browser workers are not supported.

## Isolation

Use the same [project budget](../README.md#project-budget) for the bot, native worker and display service. Build and deploy matching images: the worker's temporary `files.json` index includes exact byte counts for bounded output reads. It is not a published manifest. The stored artifact format is unchanged.

- **QEMU:** The bot image includes two local Gondolin images. Each phase gets a fresh offline guest and a read-only input mount. The guest is destroyed before the next phase. With a project budget of N MiB, the build guest gets 768 + N MiB for the build and its output filesystem. The render guest gets 1536 + 2N MiB for Chromium and its asset buffers. At the default budget, these are 896 MiB and 1792 MiB respectively.
- **Native:** The `three-native` Compose profile runs `three-worker` without external networking, bot credentials, workspace mounts or publication storage. The only shared mount between the bot and worker is the socket volume, read-only in the bot at `/run/sumire-three`. Bounded snapshots and results pass over that Unix socket. No Docker API access is needed. If the worker is unavailable, builds fail instead of executing in the bot.
- The native service has a read-only root, a 1280 MiB temporary filesystem, a quota of two CPUs, a 3072 MiB memory limit and a 256-task limit. The temporary filesystem can hold both 512 MiB trees plus 256 MiB of scratch space. Its use counts against the memory limit. Each phase starts with a fresh directory and PID namespace. Disconnecting cancels the process tree. The next phase waits for cleanup. The Docker host must permit unprivileged user namespaces under the supplied seccomp profile. The worker drops all default Docker capabilities except `SYS_CHROOT`. Chromium's namespace sandbox needs it in the bounding set. The worker runs as a non-root user with no effective capabilities. Do not disable the sandbox to work around a launch failure. This is container isolation, not a new VM per phase.

## Frame checks

The preview checks the current framebuffer on a draw. It skips repeated checks on an offscreen target until the binding can change. After a slow visible draw, it defers recurring animation callbacks in proportion to frame cost. It lets new callbacks and completed resources trigger work. After tracked requests finish, the first settling pass lets queued application callbacks run for one frame. This lets a slow loading screen give way to the next draw. Throttling resumes before the next frame. Static scenes do not need an animation callback. The renderer checks for a stable request set across successive frames. Both the loading screen and the draw after assets load must fit the original 120-second frame budget. The renderer checks page state, pauses animation, captures the PNG and checks again. A changed request set during capture fails the preview. The published files are unchanged. The host accepts only ordered stage markers from the renderer. It does not log browser output or page data. See [Three.js preview failures](../../../TROUBLESHOOTING.md#threejs-preview-failures).

See the [worker limits](../src/types.ts) for caps, per-phase deadlines, and viewport sizes. Nothing in the workers can approve or publish a project.

## Build dependencies

The lockfile generator requires a flat Vite and Three.js dependency tree.
Keep Rolldown's version of `@oxc-project/types` at the root. Sentry's
`oxc-parser` can use a nested version. After updating Vite or Sentry, verify
the guest dependency install from the repository root:

```sh
docker build --target three-build-dependencies .
```

CI runs this stage separately from the production application import check.

## Offline smoke test

Run from the repository root with Linux containers. Builds need access to package and browser repositories. Tests use synthetic files, no bot credentials and no production volumes. Use a Docker host that supports the selected backend.

### Native

Build both targets. Run the isolated worker, then run the fixture from the native bot image without starting the bot:

```sh
docker build --target three-native-worker -t sumire:check-three-worker .
docker build --target runtime-native -t sumire:check-three-client .
(
  set -eu
  socket=$(docker volume create)
  worker=$(docker run -d --rm --init --network none --read-only \
    --cap-drop AUDIT_WRITE --cap-drop CHOWN --cap-drop DAC_OVERRIDE \
    --cap-drop FOWNER --cap-drop FSETID --cap-drop KILL \
    --cap-drop MKNOD --cap-drop NET_BIND_SERVICE --cap-drop NET_RAW \
    --cap-drop SETFCAP --cap-drop SETGID --cap-drop SETPCAP --cap-drop SETUID \
    --security-opt no-new-privileges:true \
    --security-opt seccomp=./apps/bot/resources/chromium/seccomp-profile.json \
    --cpus 2 --memory 3072m --pids-limit 256 --tmpfs /tmp:rw,nosuid,nodev,size=1280m \
    -v "$socket:/run/sumire-three" sumire:check-three-worker)
  trap 'docker rm -f "$worker"; docker volume rm "$socket"' EXIT
  docker exec "$worker" sh -ec 'for n in 1 2 3 4 5; do test ! -S /run/sumire-three/worker.sock || exit 0; sleep 1; done; exit 1'
  docker run --rm --init --network none --entrypoint node \
    -v "$socket:/run/sumire-three:ro" sumire:check-three-client \
    /app/packages/three-projects/scripts/check-three-project-worker.mjs --native --runs=3
  docker exec "$worker" sh -ec 'test -z "$(ls -A /tmp)"'
)
```

The native fixture prints the client container's memory peak. To measure the worker separately on cgroup v2, run `docker exec "$worker" grep . /sys/fs/cgroup/memory.peak` before cleanup. Confirm the worker returns to an empty `/tmp` after the test.

### QEMU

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

### Expected results

Each command runs each positive fixture three times, then checks a synchronous single draw, a throttled loop that replaces its loading screen without a network request, invalid source paths, unsupported imports, missing assets, blocked requests, cancellation and a context that never draws. The two positive fixtures use TypeScript, GLB, glTF with an embedded buffer, a PNG texture, a custom shader, a translation track and postprocessing. One animates 5,400 separate meshes. The other displays a magenta loading frame before requesting its model and texture. A screenshot of the loading frame fails.

Check the exit status and the `PASS` lines, including build, preview and cleanup times. The limits are 60 seconds for the build and 270 seconds for **both** views together. The test decodes desktop (640×420) and mobile (320×480) PNGs, checks the orange center and blue corner, and prints the manifest SHA-256. The evidence directory contains only synthetic builds and images. Do not mount a bot volume, credentials or project data.

For one iteration omit `--runs=3`. To isolate one positive workload, add `--positive-only --fixture=heavy` or `--positive-only --fixture=delayed`. Use the same CPU architecture and avoid concurrent workloads for comparisons. The smoke test does not deploy or publish a project.

For a development comparison with an existing matching image, keep the locked dependencies and both guest images identical. Run `npm run build --workspace packages/three-projects`. In the disposable, network-disabled container, mount the compiled package, the smoke script and the renderer read-only. Before the render command, copy only the new `render.mjs` to `/opt/worker/render.mjs` in the guest's temporary copy-on-write filesystem. Record the image, commit, architecture and this substitution with the results. This checks the new code, not the packaging of a fresh deployment image.
