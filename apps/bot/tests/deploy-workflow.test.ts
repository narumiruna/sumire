import { readFileSync } from "node:fs"
import { expect, it } from "vitest"

it("recreates the container with the current policy and waits for health before pruning", () => {
  const workflow = readFileSync(
    new URL("../../../.github/workflows/deploy.yml", import.meta.url),
    "utf8",
  )
  expect(workflow).toContain(
    "docker compose up -d --no-build --remove-orphans --force-recreate --wait --wait-timeout 180\n          docker image prune -f",
  )
  expect(workflow).toContain("if: always()\n        run: rm -f .env")
  expect(workflow.match(/^ +BOT_VM_BACKEND: .+$/gm)).toEqual([
    `      BOT_VM_BACKEND: \${{ vars.BOT_VM_BACKEND || 'native' }}`,
  ])
  expect(workflow).toContain(`"BOT_VM_BACKEND=\${BOT_VM_BACKEND}"`)
  expect(workflow).toContain(`SENTRY_DSN: \${{ secrets.SENTRY_DSN }}`)
  expect(workflow).toContain(`"SENTRY_DSN=\${SENTRY_DSN}"`)
  expect(workflow).toContain(`SUMIRE_ORIGIN: \${{ vars.SUMIRE_ORIGIN }}`)
  expect(workflow).toContain(`"SUMIRE_ORIGIN=\${SUMIRE_ORIGIN}"`)
  expect(workflow).toContain(
    'if [[ "$BOT_VM_BACKEND" == qemu && "$SUMIRE_ORIGIN" =~ [^[:space:]] ]]; then',
  )
  expect(workflow).toContain("docker compose build sumire")
  expect(workflow).not.toMatch(/ADMIN_ORIGIN|THREE_PROJECTS_BASE_DOMAIN/)
  expect(workflow).toContain("export COMPOSE_PROFILES=three-projects")
  expect(workflow).toContain("docker compose --profile three-projects stop three-projects")
  const compose = readFileSync(new URL("../../../compose.yaml", import.meta.url), "utf8")
  expect(compose).toContain(`target: runtime-\${BOT_VM_BACKEND:-qemu}`)
  expect(compose).toContain(`BOT_VM_BACKEND: \${BOT_VM_BACKEND:-qemu}`)
  expect(compose).toContain("profiles: [three-projects]")
  expect(compose).not.toMatch(/ADMIN_ORIGIN|THREE_PROJECTS_BASE_DOMAIN/)
  const display = compose.split("\n  three-projects:\n")[1]
  expect(display).toContain(`SUMIRE_ORIGIN: \${SUMIRE_ORIGIN:-}`)
  expect(display).not.toContain("env_file:")
  expect(compose).toContain("three-project-public:/var/lib/sumire-three-projects:ro")
  expect(compose).toContain("env_file:\n      - .env")
  expect(compose).toContain("healthcheck:")
  expect(compose).toContain("/healthz")
})
