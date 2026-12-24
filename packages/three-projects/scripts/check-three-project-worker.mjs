import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { link, mkdir, mkdtemp, readFile, rm, symlink, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { digest, makeManifest } from "@narumitw/sumire-three-projects/artifacts"
import { threeProjectLimits } from "@narumitw/sumire-three-projects/types"
import { ThreeProjectWorker, ThreeProjectWorkerError } from "@narumitw/sumire-three-projects/worker"

// Run from a built bot image with `docker run --network none`; no bot is started.
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "positive-only": { type: "boolean" },
    native: { type: "boolean" },
    runs: { type: "string", default: "1" },
    fixture: { type: "string", default: "both" },
  },
})
const runs = Number(values.runs)
assert.ok(Number.isSafeInteger(runs) && runs >= 1 && runs <= 10)
assert.ok(["heavy", "delayed", "both"].includes(values.fixture))
assert.ok(positionals.length <= 1)
const evidence = positionals[0]
const positiveOnly = values["positive-only"]
const workspace = await mkdtemp(join(tmpdir(), "sumire-offline-three-"))
const project = join(workspace, "project")
const worker = values.native
  ? new ThreeProjectWorker({ backend: "native" })
  : new ThreeProjectWorker()
const signal = new AbortController().signal
const start = performance.now()
const log = (message) => console.log(`${Math.round(performance.now() - start)} ms: ${message}`)
const missing = (code) => (error) => error instanceof ThreeProjectWorkerError && error.code === code
const asset = (name) => join(project, "public", name)
const source = (name) => join(project, "src", name)

// Build a tiny valid GLB containing the vertex positions of one triangle.
const model = {
  asset: { version: "2.0" },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  accessors: [
    {
      bufferView: 0,
      componentType: 5126,
      count: 3,
      type: "VEC3",
      min: [-1, -1, 0],
      max: [1, 1, 0],
    },
  ],
  bufferViews: [{ buffer: 0, byteLength: 36, target: 34962 }],
  buffers: [{ byteLength: 36 }],
}
const json = Buffer.from(
  JSON.stringify(model).padEnd(4 * Math.ceil(JSON.stringify(model).length / 4)),
)
const glb = Buffer.alloc(28 + json.length + 36)
glb.write("glTF")
glb.writeUInt32LE(2, 4)
glb.writeUInt32LE(glb.length, 8)
glb.writeUInt32LE(json.length, 12)
glb.write("JSON", 16)
json.copy(glb, 20)
glb.writeUInt32LE(36, 20 + json.length)
glb.writeUInt32LE(0x004e4942, 24 + json.length)
for (const [i, p] of [-1, -1, 0, 1, -1, 0, 0, 1, 0].entries())
  glb.writeFloatLE(p, 28 + json.length + i * 4)
const gltf = Buffer.from(
  JSON.stringify({
    ...model,
    buffers: [
      {
        byteLength: 36,
        uri: `data:application/octet-stream;base64,${glb.subarray(-36).toString("base64")}`,
      },
    ],
  }),
)
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQMAAAAl21bKAAAABlBMVEUAAP////973JksAAAACklEQVQI12NgAAAAAgAB4iG8MwAAAABJRU5ErkJggg==",
  "base64",
)
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="./src/style.css"><title>Offline Three.js worker</title><button type="button">Change view</button><script type="module" src="./src/app.ts"></script>`
function application(delayed) {
  return `
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

async function main() {
  const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
  const gl = renderer.getContext();
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  if (!debug || !gl.getParameter(debug.UNMASKED_RENDERER_WEBGL).includes('SwiftShader')) throw Error('Expected SwiftShader');
  renderer.setSize(innerWidth, innerHeight);
  document.body.append(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x23405a);
  const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.01, 100);
  camera.position.z = 3.4;
  ${
    delayed
      ? `// A visible loading screen is not the final frame. Start both loads
  // only after two additional rAF callbacks, then draw once on the next rAF.
  const loading = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ color: 0xff00ff }));
  scene.add(loading);
  renderer.render(scene, camera);
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  scene.remove(loading);
  `
      : ""
  }const [{ scene: mesh }, embedded, texture] = await Promise.all([
    new GLTFLoader().loadAsync('./triangle.glb'),
    new GLTFLoader().loadAsync('./triangle.gltf'),
    new THREE.TextureLoader().loadAsync('./pixel.png'),
  ]);
  if (!embedded.scene.children[0].isMesh) throw Error('Expected embedded glTF positions');
  const mixer = new THREE.AnimationMixer(mesh);
  const track = new THREE.NumberKeyframeTrack('.position[x]', [0, 1], [0, .1]);
  mixer.clipAction(new THREE.AnimationClip('move', 1, [track])).play();
  mixer.update(.5);
  if (Math.abs(mesh.position.x - .05) > .001) throw Error('Expected animated translation');
  const material = new THREE.ShaderMaterial({
    uniforms: { tint: { value: new THREE.Color(0xfb8d49) }, tex: { value: texture } },
    vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform vec3 tint; uniform sampler2D tex; void main() { gl_FragColor = vec4(tint * (0.7 + 0.3 * texture2D(tex, vec2(0.5)).z), 1.0); }',
  });
  mesh.traverse((object) => { if (object.isMesh) object.material = material; });
  scene.add(mesh);
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new OutputPass());
  // Intentionally use separate draw calls to exercise software rendering under QEMU.
  const box = new THREE.BoxGeometry(0.05, 0.045, 0.04);
  for (let i = 0; i < ${delayed ? 0 : 5400}; i++) {
    const obj = new THREE.Mesh(box, material);
    obj.position.set(
      (i % 60 - 29.5) * 0.07, // Keep the center pixel clear for the GLB check.
      (Math.floor(i / 60) % 30 - 15) * 0.07,
      -0.4 - Math.floor(i / 1800) * 0.05,
    );
    scene.add(obj);
  }
  function loop() {
    ${delayed ? "" : "requestAnimationFrame(loop);"}
    mixer.update(.01);
    mesh.rotation.z += 0.001;
    composer.render();
  }
  await new Promise((resolve) => requestAnimationFrame(resolve));
  loop();
  const rgba = new Uint8Array(4);
  gl.readPixels(innerWidth / 2, innerHeight / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  if (rgba[0] < 200 || rgba[1] > 160 || rgba[2] > 90 || rgba[3] !== 255) throw Error('Expected shaded triangle');
  document.querySelector('button').addEventListener('click', () => {
    mesh.rotation.z = 0.55;
    material.uniforms.tint.value.set(0x59e2ac);
    composer.render();
  });
}
void main();
`
}

function checkPixels(png, name) {
  const { width, height } = threeProjectLimits[name]
  assert.equal(png.readUInt32BE(16), width)
  assert.equal(png.readUInt32BE(20), height)
  // Inspect the actual PNG, not just the page's WebGL buffer. ffmpeg is
  // already installed in the runtime image.
  const pixels = execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      "pipe:0",
      "-frames:v",
      "1",
      "-pix_fmt",
      "rgb24",
      "-f",
      "rawvideo",
      "pipe:1",
    ],
    { input: png, maxBuffer: width * height * 4 },
  )
  assert.equal(pixels.length, width * height * 3)
  const rgb = (x, y) => [...pixels.subarray(3 * (width * y + x), 3 * (width * y + x + 1))]
  const center = rgb(width / 2, height / 2)
  const corner = rgb(width - 2, height - 2)
  log(`${name} ${width}x${height} center=${center} corner=${corner} bytes=${png.length}`)
  for (const [actual, expected] of [
    [center, [251, 141, 73]],
    [corner, [35, 64, 90]],
  ]) {
    assert.ok(
      actual.every((value, i) => Math.abs(value - expected[i]) <= 6),
      `Expected ${expected}, got ${actual}`,
    )
  }
}

function trace(label) {
  const start = performance.now()
  let last = start
  let preview
  let closing = false
  let cleanupMs = 0
  const steps = []
  let first
  const report = (stage, details = { step: stage, protocol: "legacy" }) => {
    const now = performance.now()
    if (stage === "render_vm" || stage === "render_native") preview = now
    if (closing) cleanupMs += now - last
    closing = !details.code && details.step.endsWith("_close")
    const key = details.viewport ? `${details.viewport}_${details.step}` : details.step
    if (!details.code) steps.push(key)
    else first ??= { stage, ...details }
    log(`${label} +${Math.round(now - last)}ms ${stage} ${JSON.stringify(details)}`)
    last = now
  }
  function timing() {
    const now = performance.now()
    const build = Math.round((preview ?? now) - start)
    const render = Math.round(now - (preview ?? now))
    const cleanup = steps.includes("browser")
      ? "unknown"
      : `${Math.round(cleanupMs + (closing ? now - last : 0))}ms`
    return `total=${Math.round(now - start)}ms build=${build}ms preview=${render}ms cleanup=${cleanup}`
  }
  return { steps, report, timing, first: () => first }
}

function viewSteps(viewport) {
  return [
    "context",
    "navigate",
    "webgl",
    "draw",
    "resources",
    "settle",
    "state",
    "pause",
    "capture",
    "verify",
    "context_close",
  ].map((step) => `${viewport}_${step}`)
}

async function positive(fixture, run) {
  const label = `${fixture}-${run}`
  await writeFile(source("app.ts"), application(fixture === "delayed"))
  const { report, steps, timing, first } = trace(label)
  let elapsed
  try {
    const result = await worker.build(
      workspace,
      values.native ? "project" : "/workspace/project",
      signal,
      report,
    )
    elapsed = timing()
    // The same script can run on the baseline image for a like-for-like comparison.
    const legacy = [
      "source",
      "build_vm",
      "build",
      "artifact",
      "render_vm",
      "render_start",
      "browser",
      "desktop_load",
      "desktop_frame",
      "desktop_idle",
      "desktop_capture",
      "mobile_load",
      "mobile_frame",
      "mobile_idle",
      "mobile_capture",
      "browser_close",
      "images",
    ]
    assert.deepEqual(
      steps,
      steps.includes("browser")
        ? legacy
        : [
            "source",
            values.native ? "build_native" : "build_vm",
            "build",
            "artifact",
            ...(values.native ? [] : ["build_vm_close"]),
            values.native ? "render_native" : "render_vm",
            "render_start",
            "launch",
            ...viewSteps("desktop"),
            ...viewSteps("mobile"),
            "browser_close",
            "images",
            ...(values.native ? [] : ["render_vm_close"]),
          ],
    )
    assert.deepEqual(result.files.find(({ path }) => path === "triangle.glb")?.bytes, glb)
    assert.deepEqual(result.files.find(({ path }) => path === "triangle.gltf")?.bytes, gltf)
    assert.deepEqual(result.files.find(({ path }) => path === "pixel.png")?.bytes, pixel)
    const output = evidence && (fixture === "heavy" && run === 1 ? evidence : join(evidence, label))
    if (output) {
      await mkdir(output, { recursive: true })
      await writeFile(
        join(output, "build.json"),
        JSON.stringify({
          files: result.files.map(({ path, bytes }) => ({ path, data: bytes.toString("base64") })),
          browserVersion: result.browserVersion,
        }),
      )
      for (const name of ["desktop", "mobile"])
        await writeFile(join(output, `${name}.png`), result[name])
    }
    for (const name of ["desktop", "mobile"]) checkPixels(result[name], name)
    const sha = digest(makeManifest(result.files))
    log(`PASS ${label} ${elapsed} Chromium=${result.browserVersion} SHA-256=${sha}`)
    return result
  } catch (error) {
    const code = error instanceof ThreeProjectWorkerError ? error.code : "fixture_check"
    log(
      `FAIL ${label} ${elapsed ?? timing()} code=${code} first=${JSON.stringify(first() ?? "none")}`,
    )
    process.exitCode = 1
  }
}

async function validateSource() {
  await assert.rejects(worker.build(workspace, "../project", signal), missing("source"))
  const extra = asset("extra.png")
  await symlink(asset("pixel.png"), extra)
  await assert.rejects(worker.build(workspace, "project", signal), missing("source"))
  await rm(extra)
  await link(asset("pixel.png"), extra)
  await assert.rejects(worker.build(workspace, "project", signal), missing("source"))
  await rm(extra)
  await writeFile(extra, "")
  await truncate(extra, threeProjectLimits.sourceBytes + 1)
  await assert.rejects(worker.build(workspace, "project", signal), missing("limit"))
  await rm(extra)
  log("Source validation passed")
}

// Use the same pixel contract as the GLB scene, without any resource
// requests that could release a deferred application callback.
async function checkFrame(animated) {
  const label = animated ? "throttled" : "static"
  const frames = trace(label)
  const result = await worker.preview(
    [
      {
        path: "index.html",
        bytes: Buffer.from('<body><canvas></canvas><script src="./main.js"></script>'),
      },
      {
        path: "main.js",
        bytes: Buffer.from(`
      document.body.style.margin = '0';
      const canvas = document.querySelector('canvas');
      canvas.width = innerWidth;
      canvas.height = innerHeight;
      const gl = canvas.getContext('webgl2', {preserveDrawingBuffer:true});
      const shader = (type,source) => {
        const item=gl.createShader(type);
        gl.shaderSource(item,source);
        gl.compileShader(item);
        return item;
      };
      const program=gl.createProgram();
      gl.attachShader(program,shader(gl.VERTEX_SHADER, '#version 300 es\\nvoid main(){vec2 p[3]=vec2[3](vec2(-.6,-.6),vec2(.6,-.6),vec2(0,.6));gl_Position=vec4(p[gl_VertexID],0.,1.);}'));
      gl.attachShader(program,shader(gl.FRAGMENT_SHADER,'#version 300 es\\nprecision highp float;out vec4 c;void main(){c=vec4(251.,141.,73.,255.)/255.;}'));
      gl.linkProgram(program);
      gl.useProgram(program);
      function draw(loading) {
        if (loading) gl.clearColor(1,0,1,1);
        else gl.clearColor(35/255,64/255,90/255,1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLES,0,3);
      }
      if (${animated}) {
        // Advance only the page clock. The loading frame costs 150 ms and
        // the next callback stays throttled until the worker lets it run.
        let clock = 0;
        performance.now = () => clock;
        function loop() {
          requestAnimationFrame(loop);
          draw(clock === 0);
          clock += 150;
        }
        requestAnimationFrame(loop);
      } else draw(false);
    `),
      },
    ],
    signal,
    frames.report,
  )
  for (const name of ["desktop", "mobile"]) checkPixels(result[name], name)
  log(`${label} frame validation passed`)
}

async function negative(result) {
  const missingModel = trace("missing")
  await assert.rejects(
    worker.preview(
      result.files.filter(({ path }) => path !== "triangle.glb"),
      signal,
      missingModel.report,
    ),
    missing("asset"),
  )
  assert.equal(missingModel.first()?.assetKind, "model")
  assert.equal(missingModel.first()?.assetReason, "not_in_manifest")
  const external = result.files.map((file) =>
    file.path === "index.html"
      ? {
          path: file.path,
          bytes: Buffer.concat([
            file.bytes,
            Buffer.from('<img src="https://assets.example.invalid/local-only.png" alt="">'),
          ]),
        }
      : file,
  )
  const network = trace("network")
  await assert.rejects(worker.preview(external, signal, network.report), missing("network"))
  assert.equal(network.first()?.assetReason, "policy_blocked")
  log("Missing and blocked asset validation passed")

  await writeFile(source("app.ts"), 'import "unavailable-package";')
  await assert.rejects(worker.build(workspace, "project", signal), missing("build"))
  const controller = new AbortController()
  const reason = new Error("Fixture cancelled")
  const pending = worker.preview(result.files, controller.signal, (stage) => {
    if (values.native && stage === "desktop_frame") controller.abort(reason)
  })
  const timer = setTimeout(() => controller.abort(reason), values.native ? 15_000 : 1_000)
  try {
    await assert.rejects(pending, (error) => error === reason)
  } finally {
    clearTimeout(timer)
  }
  log("Build and cancellation validation passed")
  const invisible = trace("no-draw")
  await assert.rejects(
    worker.preview(
      [
        {
          path: "index.html",
          bytes: Buffer.from('<canvas></canvas><script src="./main.js"></script>'),
        },
        {
          path: "main.js",
          bytes: Buffer.from("document.querySelector('canvas').getContext('webgl2');"),
        },
      ],
      signal,
      invisible.report,
    ),
    missing("timeout"),
  )
  assert.equal(invisible.first()?.step, "draw")
  assert.equal(invisible.first()?.reason, "page_timeout")
  log("No visible draw correctly timed out")
}

try {
  await mkdir(join(project, "public"), { recursive: true })
  await mkdir(join(project, "src"))
  await writeFile(join(project, "index.html"), html)
  await writeFile(source("app.ts"), application(false))
  await writeFile(
    source("style.css"),
    "body { margin: 0; color: white; } button { position: absolute; inset: 1rem auto auto 1rem; } canvas { display: block; }",
  )
  await writeFile(asset("triangle.glb"), glb)
  await writeFile(asset("triangle.gltf"), gltf)
  await writeFile(asset("pixel.png"), pixel)
  // Ignored root files must not influence or appear in the build.
  for (const name of [".env", "package.json", "vite.config.mjs", "postcss.config.mjs"]) {
    await writeFile(join(project, name), "This is not a build input.\n")
  }

  if (!positiveOnly) await validateSource()
  let result
  for (let run = 1; run <= runs; run++) {
    for (const fixture of values.fixture === "both" ? ["heavy", "delayed"] : [values.fixture]) {
      result = (await positive(fixture, run)) ?? result
    }
  }
  if (!positiveOnly && result) {
    await checkFrame(false)
    await checkFrame(true)
    await negative(result)
  }
} finally {
  await worker.close()
  await rm(workspace, { recursive: true, force: true })
  const peak = await readFile("/sys/fs/cgroup/memory.peak", "utf8").catch(() => "not available")
  console.log(`Container memory peak (bytes): ${peak.trim()}`)
}
