import type { ThreeSceneSpec } from "@narumitw/sumire-contracts/three-scenes"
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
import { watchScene } from "./three-scene-sync.js"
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
const blank = element("blank-canvas")
const metadata = element("scene-metadata")
const sceneControls = element("scene-controls")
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
  blank.hidden = true
  sceneControls.hidden = true
  viewMessage.prepend(metadata)
  viewMessage.hidden = false
  status.textContent = message
}

function showView() {
  info.prepend(metadata)
  viewMessage.hidden = true
  canvas.hidden = false
  sceneControls.hidden = false
}

function getWebGL2Context() {
  try {
    return canvas.getContext("webgl2", { alpha: false, antialias: true })
  } catch {
    return null
  }
}

function buildScene(data: ThreeSceneSpec) {
  const scene = new Scene()
  scene.background = new Color(data.background)
  if (data.fog) scene.fog = new Fog(data.fog.color, data.fog.near, data.fog.far)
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

  return {
    scene,
    radius,
    target,
    position: new Vector3(...data.camera.position),
    shadows: data.shadows ?? false,
    animated: objects.animated,
    update: objects.update,
    dispose() {
      objects.dispose()
      sun.shadow.dispose()
    },
  }
}

function renderScene(data: ThreeSceneSpec, context: WebGL2RenderingContext) {
  const renderer = new WebGLRenderer({ canvas, context })
  let current = buildScene(data)
  renderer.shadowMap.enabled = current.shadows
  const camera = new PerspectiveCamera()
  const controls = new OrbitControls(camera, canvas)
  controls.mouseButtons.MIDDLE = null
  let adjusted = false
  const resetView = () => {
    const distance = current.position.distanceTo(current.target)
    camera.position.copy(current.position)
    controls.target.copy(current.target)
    controls.minDistance = distance / 20
    controls.maxDistance = distance * 10
    camera.near = controls.minDistance / 10
    camera.far = controls.maxDistance + current.radius
    camera.updateProjectionMatrix()
    controls.update()
    adjusted = false
  }
  resetView()

  let active = true
  const draw = () => {
    if (active) renderer.render(current.scene, camera)
  }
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

  const listeners = new AbortController()
  const options = { signal: listeners.signal }
  const zoomIn = () => controls.dollyIn(0.85)
  const zoomOut = () => controls.dollyOut(0.85)
  element("zoom-in").addEventListener("click", zoomIn, options)
  element("zoom-out").addEventListener("click", zoomOut, options)
  element("reset-view").addEventListener("click", resetView, options)
  const toolbar = element("camera-controls")
  const buttons = Array.from(toolbar.querySelectorAll("button"))
  toolbar.addEventListener(
    "keydown",
    (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
      if (!(event.target instanceof HTMLButtonElement)) return
      event.preventDefault()
      const step = event.key === "ArrowLeft" ? -1 : 1
      buttons.at((buttons.indexOf(event.target) + step) % buttons.length)?.focus()
    },
    options,
  )
  canvas.addEventListener(
    "pointerdown",
    (event) => {
      // Prevent the browser's middle-button autoscroll or paste.
      if (event.button === 1) event.preventDefault()
    },
    options,
  )
  canvas.addEventListener(
    "auxclick",
    (event) => {
      if (event.button !== 1) return
      event.preventDefault()
      resetView()
    },
    options,
  )
  canvas.addEventListener(
    "keydown",
    (event) => {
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
    },
    options,
  )
  canvas.addEventListener(
    "webglcontextlost",
    () => {
      showMessage("The 3D view stopped working. Reload the page if it does not return.")
    },
    options,
  )
  canvas.addEventListener(
    "webglcontextrestored",
    () => {
      resize()
      showView()
    },
    options,
  )

  resize()
  const changed = () => {
    adjusted = true
    draw()
  }
  controls.addEventListener("change", changed)
  const observer = new ResizeObserver(resize)
  observer.observe(viewport)
  window.addEventListener("resize", resize, options)

  const motion = element<HTMLButtonElement>("toggle-motion")
  const preference = matchMedia("(prefers-reduced-motion: reduce)")
  const timer = new Timer()
  timer.connect(document)
  let elapsed = 0
  let play = !preference.matches
  const animate = () => {
    timer.update()
    elapsed += Math.min(timer.getDelta(), 0.1)
    current.update(elapsed)
    draw()
  }
  const updateMotion = () => {
    motion.hidden = !current.animated
    motion.textContent = play ? "Pause animation" : "Play animation"
    timer.update()
    renderer.setAnimationLoop(active && play && current.animated ? animate : null)
  }
  motion.addEventListener(
    "click",
    () => {
      play = !play
      updateMotion()
    },
    options,
  )
  preference.addEventListener(
    "change",
    () => {
      if (preference.matches) {
        play = false
        updateMotion()
      }
    },
    options,
  )
  updateMotion()
  showView()

  return {
    replace(data: ThreeSceneSpec) {
      // Follow authored framing until this viewer takes control. Reset uses the latest framing.
      const previous = current
      const previousFar = camera.far
      current = buildScene(data)
      controls.removeEventListener("change", changed)
      try {
        current.update(elapsed)
        renderer.shadowMap.enabled = current.shadows
        if (!adjusted) resetView()
        else {
          camera.far =
            controls.maxDistance + current.radius + controls.target.distanceTo(current.target)
          camera.updateProjectionMatrix()
        }
        draw()
      } catch (error) {
        current.dispose()
        current = previous
        renderer.shadowMap.enabled = current.shadows
        if (!adjusted) resetView()
        camera.far = previousFar
        camera.updateProjectionMatrix()
        draw()
        throw error
      } finally {
        controls.addEventListener("change", changed)
      }
      previous.dispose()
      updateMotion()
    },
    setActive(enabled: boolean) {
      if (enabled === active) return
      active = enabled
      updateMotion()
      if (active) resize()
    },
    dispose() {
      listeners.abort()
      renderer.setAnimationLoop(null)
      observer.disconnect()
      controls.removeEventListener("change", changed)
      controls.dispose()
      timer.dispose()
      current.dispose()
      renderer.dispose()
    },
  }
}

function loadScene() {
  const scenePath = /^\/three\/[0-9a-f]{32}$/.exec(window.location.pathname)?.[0]
  if (!scenePath) {
    showMessage("This scene is not available.")
    return
  }

  const toggle = element<HTMLButtonElement>("toggle-project")
  const frame = document.createElement("iframe")
  frame.title = "Published Three.js project"
  frame.referrerPolicy = "no-referrer"
  // Same-host projects must run with an opaque origin, including after navigation.
  frame.sandbox.add("allow-scripts")
  frame.setAttribute("credentialless", "")
  let projectRevision: number | undefined
  let preferDrawing = false
  let active = true
  const interrupted = element("updates-paused")
  const title = element("scene-title")
  const description = element("scene-description")
  let view: ReturnType<typeof renderScene> | undefined
  // Do not allocate a second WebGL renderer just to keep a fallback drawing hidden.
  let pending: ThreeSceneSpec | undefined
  const showDrawing = () => {
    if (!active || frame.isConnected || !pending) return
    const data = pending
    pending = undefined
    if (view) view.replace(data)
    else {
      const context = getWebGL2Context()
      if (context) view = renderScene(data, context)
      else showMessage("The 3D view needs WebGL 2, which is unavailable in this browser.")
    }
  }
  const showProject = () => {
    const showingProject = projectRevision !== undefined && !preferDrawing
    if (showingProject) {
      hideInfo()
      const source = `${scenePath}/project/${projectRevision}/index.html`
      if (frame.getAttribute("src") !== source) frame.src = source
      if (!frame.isConnected) viewport.after(frame)
    } else {
      frame.remove()
    }
    viewport.inert = showingProject
    toggle.hidden = projectRevision === undefined || !blank.hidden
    toggle.textContent = showingProject ? "Show drawing" : "Show project"
    view?.setActive(active && !showingProject)
    showDrawing()
  }
  toggle.addEventListener("click", () => {
    preferDrawing = !preferDrawing
    showProject()
  })
  showMessage("Loading scene…")
  watchScene(scenePath, {
    display(data, waiting) {
      document.title = `${data.title} | Sumire`
      title.textContent = data.title
      description.textContent = data.description
      description.hidden = !data.description
      blank.hidden = !waiting
      if (waiting) viewMessage.hidden = true
      else pending = data
      showProject()
    },
    setProject(revision) {
      if (projectRevision === revision) return showDrawing()
      projectRevision = revision
      showProject()
    },
    setInterrupted(paused) {
      interrupted.hidden = !paused
    },
    setActive(enabled) {
      active = enabled
      view?.setActive(active && !frame.isConnected)
    },
    unavailable() {
      document.title = "3D scene | Sumire"
      title.textContent = "3D scene"
      description.textContent = ""
      description.hidden = true
      interrupted.hidden = true
      canvas.width = 0
      showMessage("This scene is not available.")
    },
    failed() {
      showMessage("Could not load this scene. Reload the page to try again.")
    },
    dispose() {
      pending = undefined
      view?.dispose()
      view = undefined
    },
  })
}

loadScene()
