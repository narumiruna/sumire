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
  expect(workflow).toContain(`THREE_PROJECT_MAX_MIB: \${{ vars.THREE_PROJECT_MAX_MIB || '128' }}`)
  expect(workflow).toContain(`"THREE_PROJECT_MAX_MIB=\${THREE_PROJECT_MAX_MIB}"`)
  expect(workflow).toContain(`SENTRY_DSN: \${{ secrets.SENTRY_DSN }}`)
  expect(workflow).toContain(`"SENTRY_DSN=\${SENTRY_DSN}"`)
  expect(workflow).toContain(`SUMIRE_ORIGIN: \${{ vars.SUMIRE_ORIGIN }}`)
  expect(workflow).toContain(`"SUMIRE_ORIGIN=\${SUMIRE_ORIGIN}"`)
  expect(workflow).toContain('if [[ "$SUMIRE_ORIGIN" =~ [^[:space:]] ]]; then')
  expect(workflow).toContain("docker compose build sumire")
  expect(workflow).toMatch(
    /if \[\[ "\$BOT_VM_BACKEND" == native && -n "\$\{COMPOSE_PROFILES:-\}" \]\]; then\s+export COMPOSE_PROFILES=three-projects,three-native\s+docker compose build three-worker/,
  )
  expect(workflow).toContain("docker compose --profile three-native stop three-worker")
  expect(workflow).not.toMatch(/ADMIN_ORIGIN|THREE_PROJECTS_BASE_DOMAIN/)
  expect(workflow).toContain("export COMPOSE_PROFILES=three-projects")
  expect(workflow).toContain("docker compose --profile three-projects stop three-projects")
  const compose = readFileSync(new URL("../../../compose.yaml", import.meta.url), "utf8")
  expect(compose).toContain(`target: runtime-\${BOT_VM_BACKEND:-qemu}`)
  expect(compose).toContain(`BOT_VM_BACKEND: \${BOT_VM_BACKEND:-qemu}`)
  expect(compose).toContain("profiles: [three-projects]")
  const worker = compose.split("\n  three-worker:\n")[1]?.split("\n  three-projects:\n")[0]
  expect(worker).toContain("profiles: [three-native]")
  expect(worker).toContain("network_mode: none")
  expect(worker).toContain("read_only: true")
  expect(worker).toContain("no-new-privileges:true")
  expect(worker).toContain("seccomp=./apps/bot/resources/chromium/seccomp-profile.json")
  expect(worker?.match(/^ {6}- [A-Z_]+$/gm)?.map((line) => line.trim().slice(2))).toEqual([
    "AUDIT_WRITE",
    "CHOWN",
    "DAC_OVERRIDE",
    "FOWNER",
    "FSETID",
    "KILL",
    "MKNOD",
    "NET_BIND_SERVICE",
    "NET_RAW",
    "SETFCAP",
    "SETGID",
    "SETPCAP",
    "SETUID",
  ])
  expect(worker).toContain("mem_limit: 3072m")
  expect(worker).toContain("/tmp:rw,nosuid,nodev,size=1280m")
  expect(worker).toContain("cpus: 2")
  expect(worker).toContain("pids_limit: 256")
  expect(worker).toContain("three-worker-socket:/run/sumire-three")
  const budget = `THREE_PROJECT_MAX_MIB: \${THREE_PROJECT_MAX_MIB-128}`
  expect(compose.split("\n  three-worker:\n")[0]).toContain(budget)
  expect(worker?.match(/^ {4}environment:\n(?: {6}.+\n)+/gm)).toEqual([
    `    environment:\n      ${budget}\n`,
  ])
  expect(worker).not.toMatch(
    /env_file:|three-project-public|\.telegramagent|docker\.sock|workdir:|ports:/,
  )
  expect(compose).toContain("three-worker-socket:/run/sumire-three:ro")
  expect(compose).not.toMatch(/ADMIN_ORIGIN|THREE_PROJECTS_BASE_DOMAIN/)
  const display = compose.split("\n  three-projects:\n")[1]
  expect(display).toContain(`SUMIRE_ORIGIN: \${SUMIRE_ORIGIN:-}`)
  expect(display).toContain(budget)
  expect(display).not.toContain("env_file:")
  expect(compose).toContain("three-project-public:/var/lib/sumire-three-projects:ro")
  expect(compose).toContain("env_file:\n      - .env")
  expect(compose).toContain("healthcheck:")
  expect(compose).toContain("/healthz")
})
