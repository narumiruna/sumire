---
"@narumitw/sumire": patch
---

Pin coding-tool VMs to QEMU so the SDK's `GONDOLIN_VMM` environment variable cannot override the sandbox backend. Reject unsupported `BOT_VM_BACKEND` values at startup.
