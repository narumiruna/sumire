# Pi Gondolin

This private workspace runs Pi Durable's `read`, `write`, `edit`, and `bash` tools in disposable QEMU guests. Each call gets a fresh VM. The chat workspace persists at `guestWorkdir` (`/workspace`).

Share one `SandboxCapacity` across `GondolinSandbox` instances. The caller supplies the workspace, skills, authorization checks, and shell environment. Call `await gondolinCodingTools(sandbox, adaptTool)` to get the Pi Durable tool registrations. The adapter converts Pi's write and edit definitions to durable tool registrations. Call `await sandbox.close()` to stop pending work.

For a bound Three.js edit, supply `currentCanvas` in the sandbox options. This trusted callback must return `{ id, root }` for the authorized coding call only, or `undefined` otherwise. Use a 32-character lowercase hexadecimal ID and an existing, absolute private directory outside the workspace and skills. Each coding VM mounts only that directory at `/threejs/<id>/` for read and write access. Use absolute paths there; relative paths still use `/workspace`. The caller must serialize edits to the same canvas.

`sandbox.run` passes `(vm, signal, resolvePath)` to its action. Call `resolvePath` on file-tool paths before guest file operations. It rejects paths under `/threejs` that do not match the current mount.

Direct and CodeMode `bash` calls return the last 2,000 lines or 50 KiB of combined output, whichever limit is reached first. For truncated output, `fullOutputPath` points to the complete file under `/workspace/.sumire-output/`.

From the repository root, after installing dependencies:

```sh
npm run build --workspace @narumitw/sumire-pi-gondolin
npm test --workspace @narumitw/sumire-pi-gondolin
```

The tests do not require QEMU. The guest image configuration, Otter launcher, and ARM64 kernel normalizer are in [`resources/`](./resources/). The [bot smoke test](../../apps/bot/scripts/check-gondolin.mjs) requires `BOT_VM_BACKEND=qemu` and a built guest image.
