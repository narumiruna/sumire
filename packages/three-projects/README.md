# Three.js project runtime

This private workspace builds, previews, and serves Three.js projects. It does not depend on the Telegram bot or manage approvals.

## Quick start

From the repository root, install the root workspace dependencies with `npm ci`. Then run:

```sh
npm run build --workspace @narumitw/sumire-three-projects
npm test --workspace @narumitw/sumire-three-projects
```

The tests start a local read-only display server and check that it serves only verified, active revision files. They need no Telegram account or guest images.

## Documentation

- [Worker packaging and offline WebGL smoke test](./resources/README.md)
- [Enable and operate Sumire project publishing](../../docs/webui.md#threejs-project-publishing)

The bot owns Telegram approvals, the publication database, and the Compose entry point. This package owns the common artifact and public-state formats. Build and render use an offline Docker worker on native or separate guests on QEMU. Only QEMU needs the optional Gondolin SDK. The public server reads artifacts but does not execute project code.
