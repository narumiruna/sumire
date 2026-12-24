---
"@narumitw/sumire": minor
---

Keep QEMU as the default coding backend and add `BOT_VM_BACKEND=native` for trusted Docker deployments. Native images omit Gondolin, QEMU, and guest images. To use read, write, edit, or bash directly or through CodeMode, grant the corresponding `native_*` permissions in the WebUI. Native tools can access bot data and credentials. Three.js project publishing requires QEMU.
