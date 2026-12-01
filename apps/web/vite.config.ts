import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

export default defineConfig({
  build: {
    rolldownOptions: {
      input: {
        index: fileURLToPath(new URL("./index.html", import.meta.url)),
        three: fileURLToPath(new URL("./three.html", import.meta.url)),
      },
      // This application runs only in the browser; React server/client boundaries do not apply.
      checks: { moduleLevelDirective: false },
      output: {
        codeSplitting: {
          groups: [
            {
              name: "feedback",
              test: /[\\/]src[\\/](feedback(?:-image)?|issues|issue-analysis)\.tsx?$/,
              includeDependenciesRecursively: false,
            },
            {
              name: "three-core",
              test: /[\\/]three[\\/]build[\\/]three\.core\.js$/,
              includeDependenciesRecursively: false,
            },
            { name: "translations", test: /[\\/]src[\\/]locales[\\/]/ },
            { name: "react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: "radix", test: /node_modules[\\/]@radix-ui[\\/]/ },
            { name: "policy", test: /[\\/]packages[\\/]policy[\\/]|node_modules[\\/]zod[\\/]/ },
          ],
        },
      },
    },
  },
  server: { proxy: { "/api": "http://127.0.0.1:17465", "/auth": "http://127.0.0.1:17465" } },
  test: { include: ["src/**/*.test.ts"] },
})
