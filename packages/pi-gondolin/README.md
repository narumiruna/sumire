# Pi Gondolin

This private workspace runs Pi Durable's `read`, `write`, `edit`, and `bash` tools in disposable QEMU guests. Each call gets a fresh VM. The chat workspace persists at `guestWorkdir` (`/workspace`).

Share one `SandboxCapacity` across `GondolinSandbox` instances. The caller supplies the workspace, skills, authorization checks, and shell environment. Call `await gondolinCodingTools(sandbox, adaptTool)` to get the Pi Durable tool registrations. The adapter converts Pi's write and edit definitions to durable tool registrations. Call `await sandbox.close()` to stop pending work.

From the repository root, after installing dependencies:

```sh
npm run build --workspace @narumitw/sumire-pi-gondolin
npm test --workspace @narumitw/sumire-pi-gondolin
```

The tests do not require QEMU. The guest image configuration, Otter launcher, and ARM64 kernel normalizer are in [`resources/`](./resources/). The [bot smoke test](../../apps/bot/scripts/check-gondolin.mjs) requires `BOT_VM_BACKEND=qemu` and a built guest image.
