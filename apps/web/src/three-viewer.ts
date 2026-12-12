import { type ThreeSceneSpec, threeSceneSpecSchema } from "@narumitw/sumire-contracts/three-scenes"
import {
  AmbientLight,
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  PerspectiveCamera,
  PointLight,
  Scene,
  SpotLight,
  Timer,
  Vector3,
  WebGLRenderer,
} from "three"
import { OrbitControls } from "three/addons/controls/OrbitControls.js"
import { buildSceneObjects } from "./three-scene-objects.js"
import "./three-viewer.css"

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const result = document.querySelector<T>(`#${id}`)
  if (!result) throw new Error(`Missing viewer element: ${id}`)
  return result
}

const canvas = element<HTMLCanvasElement>("scene-view")
const viewport = element("scene-viewport")
const status = element("status")
const viewMessage = element("view-message")
const metadata = element("scene-metadata")
const info = element("scene-info")
const infoButton = element<HTMLButtonElement>("scene-info-button")
const nativePopover = "popover" in HTMLElement.prototype

function hideInfo() {
  if (nativePopover) {
    if (info.matches(":popover-open")) info.hidePopover()
  } else {
    info.hidden = true
    infoButton.setAttribute("aria-expanded", "false")
  }
}

if (nativePopover) {
  info.hidden = false
} else {
  info.removeAttribute("popover")
  infoButton.setAttribute("aria-controls", info.id)
  infoButton.setAttribute("aria-expanded", "false")
  infoButton.addEventListener("click", () => {
    info.hidden = !info.hidden
    infoButton.setAttribute("aria-expanded", String(!info.hidden))
  })
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || info.hidden) return
    hideInfo()
    infoButton.focus()
  })
  document.addEventListener("pointerdown", (event) => {
    const target = event.target
    if (
      !info.hidden &&
      target instanceof Node &&
      !info.contains(target) &&
      !infoButton.contains(target)
    ) {
      hideInfo()
    }
  })
}

function showMessage(message: string) {
  hideInfo()
  canvas.hidden = true
  infoButton.hidden = true
  viewMessage.prepend(metadata)
  viewMessage.hidden = false
  status.textContent = message
}

function showView() {
  info.prepend(metadata)
  viewMessage.hidden = true
  canvas.hidden = false
  infoButton.hidden = false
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
  if (data.fog) scene.fog = new Fog(data.fog.color, data.fog.near, data.fog.far)
  renderer.shadowMap.enabled = data.shadows ?? false
  scene.add(new AmbientLight(0xffffff, data.light?.ambient ?? 0.8))
  const sun = new DirectionalLight(0xffffff, data.light?.directional ?? 2)
  sun.position.set(...(data.light?.position ?? [5, 10, 7]))
  scene.add(sun)

  const target = new Vector3(...data.camera.target)
  const objects = buildSceneObjects(data)
  scene.add(objects.content)
  let radius = 0
  for (const object of data.objects) {
    radius = Math.max(
      radius,
      new Vector3(...object.position).distanceTo(target) + new Vector3(...object.size).length() / 2,
    )
  }
  if (data.shadows) {
    sun.target.position.copy(target)
    scene.add(sun.target)
    sun.castShadow = true
    sun.shadow.mapSize.set(1024, 1024)
    const extent = Math.max(1, radius)
    const direction = sun.position.clone().sub(target)
    if (direction.lengthSq() === 0) direction.set(0, 1, 0)
    const distance = Math.max(direction.length(), extent + 1)
    // Moving a directional light along its axis preserves the lighting direction.
    sun.position.copy(target).addScaledVector(direction.normalize(), distance)
    Object.assign(sun.shadow.camera, {
      left: -extent,
      right: extent,
      top: extent,
      bottom: -extent,
      near: distance - extent,
      far: distance + extent,
    })
    sun.shadow.camera.updateProjectionMatrix()
    sun.shadow.normalBias = 0.03
  }
  for (const input of data.lights ?? []) {
    const light =
      input.type === "hemisphere"
        ? new HemisphereLight(input.color, input.groundColor ?? "#445566", input.intensity)
        : input.type === "spot"
          ? new SpotLight(
              input.color,
              input.intensity,
              input.distance ?? 100,
              input.angle ?? Math.PI / 4,
              0.3,
            )
          : new PointLight(input.color, input.intensity, input.distance ?? 100)
    light.position.set(...input.position)
    if (light instanceof SpotLight) {
      light.target.position.set(...(input.target ?? data.camera.target))
      scene.add(light.target)
    }
    scene.add(light)
  }

  const camera = new PerspectiveCamera()
  camera.position.set(...data.camera.position)
  const distance = camera.position.distanceTo(target)
  const controls = new OrbitControls(camera, canvas)
  controls.mouseButtons.MIDDLE = null
  controls.target.copy(target)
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
  const resetView = () => controls.reset()
  element("zoom-in").addEventListener("click", zoomIn)
  element("zoom-out").addEventListener("click", zoomOut)
  element("reset-view").addEventListener("click", resetView)
  canvas.addEventListener("pointerdown", (event) => {
    // Prevent the browser's middle-button autoscroll or paste.
    if (event.button === 1) event.preventDefault()
  })
  canvas.addEventListener("auxclick", (event) => {
    if (event.button !== 1) return
    event.preventDefault()
    resetView()
  })
  canvas.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const angle = Math.PI / 18
    const panStep = 24
    switch (event.key) {
      case "ArrowLeft":
        if (event.shiftKey) controls.pan(-panStep, 0)
        else controls.rotateLeft(angle)
        break
      case "ArrowRight":
        if (event.shiftKey) controls.pan(panStep, 0)
        else controls.rotateLeft(-angle)
        break
      case "ArrowUp":
        if (event.shiftKey) controls.pan(0, -panStep)
        else controls.rotateUp(angle)
        break
      case "ArrowDown":
        if (event.shiftKey) controls.pan(0, panStep)
        else controls.rotateUp(-angle)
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
  const observer = new ResizeObserver(resize)
  observer.observe(viewport)
  window.addEventListener("resize", resize)

  const motion = element<HTMLButtonElement>("toggle-motion")
  const preference = matchMedia("(prefers-reduced-motion: reduce)")
  const timer = new Timer()
  timer.connect(document)
  let elapsed = 0
  let playing = false
  motion.hidden = !objects.animated
  const setMotion = (enabled: boolean) => {
    playing = enabled && objects.animated
    motion.textContent = playing ? "Pause animation" : "Play animation"
    timer.update()
    renderer.setAnimationLoop(
      playing
        ? () => {
            timer.update()
            elapsed += Math.min(timer.getDelta(), 0.1)
            objects.update(elapsed)
            draw()
          }
        : null,
    )
    draw()
  }
  motion.addEventListener("click", () => setMotion(!playing))
  const reducedMotion = () => {
    if (preference.matches) setMotion(false)
  }
  preference.addEventListener("change", reducedMotion)
  setMotion(!preference.matches)
  const dispose = (event: PageTransitionEvent) => {
    if (event.persisted) return
    window.removeEventListener("pagehide", dispose)
    renderer.setAnimationLoop(null)
    observer.disconnect()
    window.removeEventListener("resize", resize)
    preference.removeEventListener("change", reducedMotion)
    controls.dispose()
    timer.dispose()
    objects.dispose()
    sun.shadow.dispose()
    renderer.dispose()
  }
  window.addEventListener("pagehide", dispose)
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
    // Validate again before allocating geometry or using renderer properties.
    const data = threeSceneSpecSchema.parse(await response.json())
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
