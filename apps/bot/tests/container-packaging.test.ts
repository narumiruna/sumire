import { readFile } from "node:fs/promises"
import { describe, expect, it } from "vitest"

const dockerfileUrl = new URL("../../../Dockerfile", import.meta.url)
const ciUrl = new URL("../../../.github/workflows/ci.yml", import.meta.url)

describe("container application packaging", () => {
  it("shares one compiled-package artifact between the bot build and production application", async () => {
    const dockerfile = await readFile(dockerfileUrl, "utf8")
    const compiledPackages = dockerfile
      .split("FROM scratch AS compiled-packages\n")[1]
      ?.split("\nFROM ")[0]
    const packages = [
      ["runtime-config-build", "runtime-config"],
      ["policy-build", "policy"],
      ["contracts-build", "contracts"],
      ["issues-build", "issues"],
      ["progress-build", "progress"],
      ["imagegen-build", "imagegen"],
      ["github-notifications-build", "github-notifications"],
      ["pi-gondolin-build", "pi-gondolin"],
      ["polymarket-build", "pi-polymarket"],
      ["url-reader-build", "url-reader"],
      ["pi-threejs-build", "pi-threejs"],
      ["pi-url-reader-build", "pi-url-reader"],
      ["three-projects-build", "three-projects"],
    ]
    expect(compiledPackages?.match(/^COPY .+$/gm)).toEqual(
      packages.map(
        ([stage, directory]) =>
          `COPY --from=${stage} /build/packages/${directory}/dist /packages/${directory}/dist`,
      ),
    )
    const build = dockerfile.split("FROM dependencies AS build\n")[1]?.split("\nFROM ")[0]
    expect(build).toContain("COPY --from=compiled-packages /packages /build/packages")
    const application = dockerfile.split(" AS runtime-application\n")[1]?.split("\nFROM ")[0]
    expect(application).toContain("COPY --from=compiled-packages /packages /app/packages")
    const admin = dockerfile.split("FROM dependencies AS admin-build\n")[1]?.split("\nFROM ")[0]
    expect(admin?.match(/^COPY --from=.+$/gm)).toEqual([
      "COPY --from=policy-build /build/packages/policy/dist /build/packages/policy/dist",
      "COPY --from=contracts-build /build/packages/contracts/dist /build/packages/contracts/dist",
      "COPY --from=issues-build /build/packages/issues/dist /build/packages/issues/dist",
    ])
  })

  it("checks a complete production application and copies that artifact into the final image", async () => {
    const dockerfile = await readFile(dockerfileUrl, "utf8")
    const application = dockerfile.split(" AS runtime-application\n")[1]?.split("\nFROM ")[0]
    expect(application).toBeDefined()
    for (const directory of ["node_modules", "apps/bot", "packages"])
      expect(application).toContain(
        `COPY --from=production-dependencies /build/${directory} /app/${directory}`,
      )
    expect(application).toContain("COPY --from=admin-build /build/apps/web/dist /app/apps/web/dist")
    expect(application).toContain(
      "RUN --network=none node --input-type=module -e \"await import('/app/apps/bot/dist/startup.js')\"",
    )
    const runtime = dockerfile.split("FROM runtime-dependencies AS runtime-base\n")[1]
    expect(runtime).toContain("COPY --from=runtime-application --chown=app:app /app /app")
    expect(runtime).not.toContain("COPY --from=production-dependencies")
    expect(runtime).toContain(
      "COPY --chown=app:app packages/pi-threejs/skills/ /app/packages/pi-threejs/skills/",
    )
    expect(runtime?.split("\nUSER app\n")[1]).toContain(
      "RUN test -r /app/packages/pi-threejs/skills/create-threejs-project/SKILL.md",
    )
  })

  it("creates runtime data directories and takes application directories from the copied artifact", async () => {
    const dockerfile = await readFile(dockerfileUrl, "utf8")
    const runtime = dockerfile.split("FROM runtime-dependencies AS runtime-base\n")[1]
    expect(runtime).toContain("WORKDIR /workdir")
    const directories = runtime
      ?.match(/&& mkdir -p ([\s\S]+?)\s+&& chown -R app:app/)?.[1]
      ?.replace(/\\\s*/g, " ")
      .trim()
      .split(/\s+/)
    expect(directories).toEqual([
      "/app/.telegramagent",
      "/app/.events",
      "/app/instructions",
      "/app/skills",
      "/app/.cache/whisper",
      "/app/.cache/transformers",
      "/app/.cache/gondolin",
    ])
    expect(runtime).toContain("&& chown -R app:app /app /workdir")
    expect(runtime).toContain("COPY --from=runtime-application --chown=app:app /app /app")
  })

  it("installs GitHub CLI in the runtime and checks tools offline as the bot user", async () => {
    const dockerfile = await readFile(dockerfileUrl, "utf8")
    const dependencies = dockerfile.split(" AS runtime-dependencies\n")[1]?.split("\nFROM ")[0]
    expect(dependencies).toMatch(/apt-get install[^\n]*\bgh\b/)

    const runtime = dockerfile.split("FROM runtime-dependencies AS runtime-base\n")[1]
    const runtimeUser = runtime?.split("\nUSER app\n")[1]
    expect(runtimeUser).toContain(
      "RUN --network=none git --version && gh --version && ssh -V && command -v ssh-keygen",
    )
  })

  it("checks Lean 4, elan and Lake offline in the shared runtime and the coding VM", async () => {
    const dockerfile = await readFile(dockerfileUrl, "utf8")
    const runtime = dockerfile.split(" AS runtime-base\n")[1]?.split("\nFROM ")[0]
    const botUser = runtime?.split("\nUSER app\n")[1]
    expect(botUser).toContain(
      "RUN --network=none elan --version && lean --version && lake --version",
    )
    expect(botUser).toContain("lake env lean --stdin")

    const guest = dockerfile.split(" AS gondolin-image\n")[1]?.split("\nFROM ")[0]
    expect(guest).toContain(
      "COPY --from=lean-guest /lean-guest/ packages/pi-gondolin/resources/rootfs/",
    )
    const check = await readFile(new URL("../scripts/check-gondolin.mjs", import.meta.url), "utf8")
    expect(check).toContain("elan --version; lean --version; lake --version")
    expect(check).toContain("lake env lean --stdin")
  })

  it("installs YouTube JavaScript dependencies and checks them offline as the bot user", async () => {
    const dockerfile = await readFile(dockerfileUrl, "utf8")
    const audio = dockerfile.split(" AS audio-dependencies\n")[1]?.split("\nFROM ")[0]
    expect(audio).toContain('"yt-dlp[default,deno]==')

    const runtimeUser = dockerfile.split(" AS runtime-base\n")[1]?.split("\nUSER app\n")[1]
    expect(runtimeUser).toContain(
      "RUN --network=none node /app/apps/bot/scripts/check-url-failures.mjs",
    )
    const check = await readFile(
      new URL("../scripts/check-url-failures.mjs", import.meta.url),
      "utf8",
    )
    expect(check).toContain('await runCommand("pip", ["show", "yt-dlp-ejs"])')
    expect(check).toContain(
      'await runCommand("deno", ["eval", "--no-config", "console.log(1 + 1)"])',
    )
  })

  it("uses native Node ASR with separate persistent weights and retains the rollback cache", async () => {
    const dockerfile = await readFile(dockerfileUrl, "utf8")
    expect(dockerfile).not.toMatch(/pip install[^\n]*(?:torch|openai-whisper)/)
    expect(dockerfile).toContain('"yt-dlp[default,deno]==2026.8.19"')
    const dependencies = dockerfile.split(" AS runtime-dependencies\n")[1]?.split("\nFROM ")[0]
    expect(dependencies).toMatch(/apt-get install[^\n]*\bpython3\b[^\n]*\bffmpeg\b/)
    const compose = await readFile(new URL("../../../compose.yaml", import.meta.url), "utf8")
    expect(compose).toContain("- transformers-cache:/app/.cache/transformers")
    expect(compose).toContain("- whisper-cache:/app/.cache/whisper")
    expect(compose).toMatch(/^ {2}transformers-cache:$/m)
    expect(compose).toMatch(/^ {2}whisper-cache:$/m)
    const runtimeUser = dockerfile.split(" AS runtime-base\n")[1]?.split("\nUSER app\n")[1]
    expect(runtimeUser).toContain(
      "RUN --network=none node /app/apps/bot/scripts/check-url-failures.mjs",
    )
    const check = await readFile(
      new URL("../scripts/check-url-failures.mjs", import.meta.url),
      "utf8",
    )
    expect(check).toContain('await runCommand("ffmpeg", ["-version"])')
    expect(check).toContain('require("onnxruntime-node")')
    expect(check).toContain('require.resolve("@huggingface/transformers")')
    expect(check).toContain('typeof transformers.pipeline, "function"')
    expect(check).toContain('!pythonPackages.includes("torch")')
    expect(check).toContain('!pythonPackages.includes("openai-whisper")')
    expect(check).not.toContain('runCommand("whisper"')
    expect(check).not.toMatch(/await\s+(?:transformers\.)?pipeline\(/)
  })

  it("keeps the QEMU installation and all VM images outside the native build graph", async () => {
    const dockerfile = await readFile(dockerfileUrl, "utf8")
    const base = dockerfile
      .split("FROM runtime-dependencies AS runtime-base\n")[1]
      ?.split("\nFROM ")[0]
    const deps = dockerfile.split(" AS runtime-dependencies\n")[1]?.split("\nFROM ")[0]
    const worker = dockerfile.split(" AS three-native-worker\n")[1]?.split("\nFROM ")[0]
    expect(worker).toContain("USER app\nENTRYPOINT")
    expect(worker).toContain("native-server.js")
    expect(worker).not.toContain("--from=runtime-application")
    for (const stage of [base, deps, worker]) {
      expect(stage).toBeDefined()
      expect(stage).not.toMatch(/qemu|--from=gondolin-image|--from=three-project-images/)
    }
    expect(dockerfile).toContain("packages/pi-gondolin/resources/image.json")
    expect(dockerfile).toContain("node_modules/@earendil-works/gondolin*")
    const native = dockerfile.split("FROM runtime-base AS runtime-native\n")[1]?.split("\nFROM ")[0]
    expect(native).toContain('"--image-backend=native"')
    expect(native).not.toMatch(/COPY|qemu/)
    const qemu = dockerfile.split("FROM runtime-base AS runtime-qemu\n")[1]?.split("\nFROM ")[0]
    expect(qemu).toContain("qemu-utils ipxe-qemu")
    expect(qemu).toContain("COPY --from=runtime-application --chown=app:app /qemu /app")
    expect(qemu).toContain("COPY --from=gondolin-image")
    expect(qemu).toContain("COPY --from=three-project-images")
    expect(qemu).toContain('"--image-backend=qemu"')
    expect(dockerfile.trimEnd()).toMatch(/FROM runtime-qemu AS runtime$/)
  })

  it("builds the same application target in CI when Docker inputs change", async () => {
    const workflow = await readFile(ciUrl, "utf8")
    for (const input of [
      "Dockerfile",
      ".dockerignore",
      "scripts/**",
      "apps/web/**",
      "packages/pi-gondolin/**",
    ])
      expect(workflow.split(`- "${input}"`)).toHaveLength(3)
    const container = workflow.split("\n  container:\n")[1]
    expect(container).toMatch(/uses: docker\/build-push-action@[a-f0-9]{40}\b/)
    expect(container).toContain("push: false")
    expect(container).toContain("target: runtime-application")
  })
})
