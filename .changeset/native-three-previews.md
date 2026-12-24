---
"@narumitw/sumire": minor
---

Build and preview interactive Three.js projects without QEMU. Native deployments use a separate offline Docker worker. With `SUMIRE_ORIGIN` configured, GitHub Actions starts the display service on both backends and the worker on native. Review existing `build_three_project` permissions and wildcard routing before upgrading: previously published projects can become reachable again. New releases still require creator confirmation.
