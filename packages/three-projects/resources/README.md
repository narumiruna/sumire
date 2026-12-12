# Three.js worker packaging

The bot image contains two local Gondolin images. The worker starts a new offline QEMU guest for each phase and destroys it before returning or starting the next phase. It runs one job at a time.

1. The build guest gets a read-only copy of `index.html`, `src/`, and optional `public/`. Use external JavaScript or TypeScript modules, CSS, relative assets, and the supplied `three` package and its addons. Put runtime assets such as GLB files and textures in `public/`. The worker does not pass workspace environment variables. The guest does not install packages or load project build configuration. `build-dependency-lock.mjs` selects the Vite and Three.js dependency closure from the root npm lock; other Sumire packages do not enter the guest.
2. The render guest gets a separate read-only mount of the validated artifact only. It serves those files from guest loopback under `/v/1/` with the display service's Content Security Policy. Each viewport needs a draw to a visible WebGL canvas. The guest returns PNGs, not browser logs or arbitrary files. Chrome Headless Shell and its glibc libraries come from the locked Playwright download; ANGLE uses SwiftShader. The renderer does not promise WebGPU or support for browser workers.

The source and artifact caps are 128 files and 16 MiB or 24 MiB, respectively. Build and render each have a separate deadline (60 seconds and 270 seconds). The two PNG files together cannot exceed 4 MiB. The desktop viewport is 640×420; the mobile viewport is 320×480. Nothing in these guests can approve or publish a project.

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
  sumire:three-worker-check /app/packages/three-projects/scripts/check-three-project-worker.mjs /evidence
printf '%s\n' "$evidence"
```

The fixture uses TypeScript, a GLB model, a PNG texture, a custom shader, and postprocessing. It checks that SwiftShader produces the expected center pixel. It writes the rendered pages and the synthetic build files to the evidence directory and prints the artifact manifest SHA-256. It checks invalid source paths, unsupported imports, missing assets, blocked requests, and cancellation without deploying a project. Production hosts should repeat the test on their deployment architecture before serving traffic.
