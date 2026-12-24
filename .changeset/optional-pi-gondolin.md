---
"@narumitw/sumire": minor
---

Default GitHub Actions deployments to `native` for trusted chats. Set the repository variable `BOT_VM_BACKEND=qemu` to retain VM isolation for coding tools. Local runs and Compose still default to QEMU. Native images omit Gondolin, QEMU, and guest images. To use read, write, edit, or bash directly or through CodeMode, grant the corresponding `native_*` permissions in the WebUI. Native tools can access bot data and credentials.
