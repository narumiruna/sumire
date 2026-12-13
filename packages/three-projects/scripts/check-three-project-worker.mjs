import assert from "node:assert/strict"
import { link, mkdir, mkdtemp, readFile, rm, symlink, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { digest, makeManifest } from "@narumitw/sumire-three-projects/artifacts"
import { threeProjectLimits } from "@narumitw/sumire-three-projects/types"
import { ThreeProjectWorker, ThreeProjectWorkerError } from "@narumitw/sumire-three-projects/worker"

// Run from a built bot image with `docker run --network none`; no bot is started.
const workspace = await mkdtemp(join(tmpdir(), "sumire-offline-three-"))
const project = join(workspace, "project")
const worker = new ThreeProjectWorker()
const signal = AbortSignal.timeout(500_000)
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
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQMAAAAl21bKAAAABlBMVEUAAP////973JksAAAACklEQVQI12NgAAAAAgAB4iG8MwAAAABJRU5ErkJggg==",
  "base64",
)
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="./src/style.css"><title>Offline Three.js worker</title><button type="button">Change view</button><script type="module" src="./src/app.ts"></script>`
const app = `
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
  const [{ scene: mesh }, texture] = await Promise.all([
    new GLTFLoader().loadAsync('./triangle.glb'), new THREE.TextureLoader().loadAsync('./pixel.png'),
  ]);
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
  for (let i = 0; i < 5400; i++) {
    const obj = new THREE.Mesh(box, material);
    obj.position.set(
      (i % 60 - 29.5) * 0.07, // Keep the center pixel clear for the GLB check.
      (Math.floor(i / 60) % 30 - 15) * 0.07,
      -0.4 - Math.floor(i / 1800) * 0.05,
    );
    scene.add(obj);
  }
  function loop() {
    requestAnimationFrame(loop);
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

try {
  await mkdir(join(project, "public"), { recursive: true })
  await mkdir(join(project, "src"))
  await writeFile(join(project, "index.html"), html)
  await writeFile(source("app.ts"), app)
  await writeFile(
    source("style.css"),
    "body { margin: 0; color: white; } button { position: absolute; inset: 1rem auto auto 1rem; } canvas { display: block; }",
  )
  await writeFile(asset("triangle.glb"), glb)
  await writeFile(asset("pixel.png"), pixel)
  // Ignored root files must not influence or appear in the build.
  for (const name of [".env", "package.json", "vite.config.mjs", "postcss.config.mjs"]) {
    await writeFile(join(project, name), "This is not a build input.\n")
  }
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

  const stages = []
  const result = await worker.build(workspace, "/workspace/project", signal, (stage) => {
    stages.push(stage)
    log(stage)
  })
  assert.deepEqual(stages, [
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
  ])
  assert.deepEqual(result.files.find(({ path }) => path === "triangle.glb")?.bytes, glb)
  assert.deepEqual(result.files.find(({ path }) => path === "pixel.png")?.bytes, pixel)
  for (const name of ["desktop", "mobile"]) {
    const png = result[name]
    assert.ok(png.length > 1000)
    assert.equal(png.readUInt32BE(16), threeProjectLimits[name].width)
    assert.equal(png.readUInt32BE(20), threeProjectLimits[name].height)
    if (process.argv[2]) await writeFile(join(process.argv[2], `${name}.png`), png)
  }
  const artifactDigest = digest(makeManifest(result.files))
  const evidence = process.argv[2]
  if (evidence) {
    await writeFile(
      join(evidence, "build.json"),
      JSON.stringify({
        files: result.files.map(({ path, bytes }) => ({ path, data: bytes.toString("base64") })),
        browserVersion: result.browserVersion,
      }),
    )
  }
  log(
    `WebGL previews passed (Chromium ${result.browserVersion}; ${result.desktop.length} and ${result.mobile.length} PNG bytes); manifest SHA-256 ${artifactDigest}`,
  )
  await assert.rejects(
    worker.preview(
      result.files.filter(({ path }) => path !== "triangle.glb"),
      signal,
    ),
    missing("asset"),
  )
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
  await assert.rejects(worker.preview(external, signal), missing("network"))
  log("Missing and blocked asset validation passed")

  await writeFile(source("app.ts"), 'import "unavailable-package";')
  await assert.rejects(worker.build(workspace, "project", signal), missing("build"))
  const controller = new AbortController()
  const reason = new Error("Fixture cancelled")
  const pending = worker.preview(result.files, controller.signal)
  const timer = setTimeout(() => controller.abort(reason), 1_000)
  try {
    await assert.rejects(pending, (error) => error === reason)
  } finally {
    clearTimeout(timer)
  }
  log("Build and cancellation validation passed")
} finally {
  await worker.close()
  await rm(workspace, { recursive: true, force: true })
  const peak = await readFile("/sys/fs/cgroup/memory.peak", "utf8").catch(() => "not available")
  console.log(`Container memory peak (bytes): ${peak.trim()}`)
}
