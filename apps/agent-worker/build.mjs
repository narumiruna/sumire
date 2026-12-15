import { build } from "esbuild"

const options = { bundle: true, format: "esm", target: "es2023", logLevel: "info" }

await build({
  ...options,
  entryPoints: ["src/index.ts", "src/agent.ts"],
  outdir: "dist",
  platform: "browser",
  conditions: ["workerd", "worker"],
  external: ["cloudflare:*", "node:*"],
})
await build({
  ...options,
  entryPoints: ["host/main.ts"],
  outfile: "dist/host.mjs",
  platform: "node",
})
