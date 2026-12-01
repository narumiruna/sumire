import type { ThreeSceneSpec } from "@narumitw/sumire-contracts/three-scenes"
import {
  AmbientLight,
  BoxGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  ExtrudeGeometry,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  Scene,
  Shape,
  SphereGeometry,
  Vector3,
  WebGLRenderer,
} from "three"
import { OrbitControls } from "three/addons/controls/OrbitControls.js"
import "./three-viewer.css"

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const result = document.querySelector<T>(`#${id}`)
  if (!result) throw new Error(`Missing viewer element: ${id}`)
  return result
}

const canvas = element<HTMLCanvasElement>("scene-view")
const viewport = element("scene-viewport")
const status = element("status")
const actions = element("view-actions")

function showMessage(message: string) {
  canvas.hidden = true
  actions.hidden = true
  status.hidden = false
  status.textContent = message
}

function showView() {
  canvas.hidden = false
  actions.hidden = false
  status.hidden = true
}

function createGeometries() {
  // A centered gable prism with its ridge along the depth (Z) axis.
  const roof = new Shape()
  roof.moveTo(-0.5, -0.5)
  roof.lineTo(0, 0.5)
  roof.lineTo(0.5, -0.5)
  roof.closePath()

  return {
    box: new BoxGeometry(1, 1, 1),
    sphere: new SphereGeometry(0.5, 32, 16),
    cylinder: new CylinderGeometry(0.5, 0.5, 1, 32),
    roof: new ExtrudeGeometry(roof, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5),
  }
}

function getWebGL2Context() {
  try {
    return canvas.getContext("webgl2", { alpha: false, antialias: true })
  } catch {
    return null
  }
}

function renderScene(data: ThreeSceneSpec, context: WebGL2RenderingContext) {
  const renderer = new WebGLRenderer({ canvas, context })
  const scene = new Scene()
  scene.background = new Color(data.background)
  scene.add(new AmbientLight(0xffffff, data.light?.ambient ?? 0.8))
  const sun = new DirectionalLight(0xffffff, data.light?.directional ?? 2)
  sun.position.set(...(data.light?.position ?? [5, 10, 7]))
  scene.add(sun)

  const target = new Vector3(...data.camera.target)
  const geometries = createGeometries()
  let radius = 0
  for (const object of data.objects) {
    const mesh = new Mesh(
      geometries[object.shape],
      new MeshLambertMaterial({ color: object.color }),
    )
    mesh.position.set(...object.position)
    mesh.scale.set(...object.size)
    if (object.rotation) mesh.rotation.set(...object.rotation)
    scene.add(mesh)
    radius = Math.max(radius, mesh.position.distanceTo(target) + mesh.scale.length() / 2)
  }

  const camera = new PerspectiveCamera()
  camera.position.set(...data.camera.position)
  const distance = camera.position.distanceTo(target)
  const controls = new OrbitControls(camera, canvas)
  controls.target.copy(target)
  controls.enablePan = false
  controls.minDistance = distance / 20
  controls.maxDistance = distance * 10
  camera.near = controls.minDistance / 10
  camera.far = controls.maxDistance + radius
  controls.update()
  controls.saveState()

  const draw = () => renderer.render(scene, camera)
  const resize = () => {
    const { clientWidth: width, clientHeight: height } = viewport
    if (!width || !height) return
    const pixelRatio = Math.min(window.devicePixelRatio, 2, Math.sqrt(4_000_000 / (width * height)))
    renderer.setDrawingBufferSize(width, height, pixelRatio)
    camera.aspect = width / height
    // Keep the horizontal view wide enough when the viewport is taller than it is wide.
    camera.fov = (360 / Math.PI) * Math.atan(Math.tan(Math.PI / 8) / Math.min(camera.aspect, 1))
    camera.updateProjectionMatrix()
    draw()
  }

  const zoomIn = () => controls.dollyIn(0.85)
  const zoomOut = () => controls.dollyOut(0.85)
  element("zoom-in").addEventListener("click", zoomIn)
  element("zoom-out").addEventListener("click", zoomOut)
  element("reset-view").addEventListener("click", () => controls.reset())
  canvas.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const angle = Math.PI / 18
    switch (event.key) {
      case "ArrowLeft":
        controls.rotateLeft(angle)
        break
      case "ArrowRight":
        controls.rotateLeft(-angle)
        break
      case "ArrowUp":
        controls.rotateUp(angle)
        break
      case "ArrowDown":
        controls.rotateUp(-angle)
        break
      case "+":
      case "=":
        zoomIn()
        break
      case "-":
        zoomOut()
        break
      default:
        return
    }
    event.preventDefault()
  })
  canvas.addEventListener("webglcontextlost", () => {
    showMessage("The 3D view stopped working. Reload the page if it does not return.")
  })
  canvas.addEventListener("webglcontextrestored", () => {
    resize()
    showView()
  })

  resize()
  controls.addEventListener("change", draw)
  new ResizeObserver(resize).observe(viewport)
  window.addEventListener("resize", resize)
  showView()
}

async function loadScene() {
  const scenePath = /^\/three\/[0-9a-f]{32}$/.exec(window.location.pathname)?.[0]
  if (!scenePath) {
    showMessage("This scene is not available.")
    return
  }

  showMessage("Loading scene…")
  try {
    const response = await fetch(`${scenePath}/data`, {
      mode: "same-origin",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
    })
    if (response.status === 404) {
      showMessage("This scene is not available.")
      return
    }
    if (!response.ok) throw new Error("Could not fetch scene data")
    // The public endpoint validates the scene before returning it.
    const data: ThreeSceneSpec = await response.json()
    document.title = `${data.title} | Sumire`
    element("scene-title").textContent = data.title
    const description = element("scene-description")
    description.textContent = data.description
    description.hidden = !data.description

    const context = getWebGL2Context()
    if (!context) {
      showMessage("The 3D view needs WebGL 2, which is unavailable in this browser.")
      return
    }
    renderScene(data, context)
  } catch {
    showMessage("Could not load this scene. Reload the page to try again.")
  }
}

void loadScene()
