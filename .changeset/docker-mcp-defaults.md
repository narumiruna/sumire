---
"@narumitw/sumire": patch
---

Use the former `mcp.docker.json` as the bundled `mcp.json`. Docker Compose mounts it at the same container path. Outside Docker, adjust or disable the Docker-only Chrome DevTools entry before first startup. Existing WebUI settings are unchanged.
