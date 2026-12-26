import { writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import type { ThreeSceneSpec } from "@narumitw/sumire-contracts/three-scenes"
import { expect, type Locator, type Page, test } from "@playwright/test"
import { build } from "vite"
import { contrast } from "./contrast.js"
import { gardenPhoto, mountFuji } from "./fixtures/three-scene-examples.js"

const origin = "http://127.0.0.1:17466"
const scenePath = `/three/${"b1".repeat(16)}`
const title = '<img src="/not-an-asset"> Hillside cabin'
const description = "A red gable roof over a cabin. <strong>On a hill.</strong>"
const cabin: ThreeSceneSpec = {
  title,
  description,
  camera: { position: [6, 5, 9], target: [0, 1.2, 0] },
  background: "#839daf",
  light: { ambient: 0.8, directional: 1.5, position: [5, 10, 7] },
  objects: [
    { shape: "box", position: [0, 0.8, 0], size: [2.6, 1.6, 3], color: "#cf9c61" },
    { shape: "roof", position: [0, 2.1, 0], size: [3.1, 1, 3.5], color: "#bf342f" },
    { shape: "sphere", position: [-2.1, 0.6, 0.2], size: [1, 1.2, 1], color: "#2b663b" },
    {
      shape: "cylinder",
      position: [1.8, 0.5, 0.3],
      size: [0.5, 1, 0.5],
      rotation: [0, 0, 0.15],
      color: "#614524",
    },
  ],
}

const files = new Map<string, { body: string | Buffer; contentType: string }>()

test.describe.configure({ mode: "default" })
test.use({
  deviceScaleFactor: 4,
  launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
})

test.beforeAll(async () => {
  const root = fileURLToPath(new URL("..", import.meta.url))
  const result = await build({ root, logLevel: "silent", build: { write: false } })
  if (Array.isArray(result) || !("output" in result)) throw new Error("Expected built viewer files")
  for (const file of result.output) {
    if (file.type === "chunk") {
      files.set(`/${file.fileName}`, { body: file.code, contentType: "text/javascript" })
    } else if (file.fileName === "three.html" || file.fileName.endsWith(".css")) {
      files.set(`/${file.fileName}`, {
        body: typeof file.source === "string" ? file.source : Buffer.from(file.source),
        contentType: file.fileName.endsWith(".css") ? "text/css" : "text/html",
      })
    }
  }
  expect(files.has("/three.html")).toBe(true)
})

async function serveViewer(
  page: Page,
  currentScene: () => ThreeSceneSpec | undefined,
  viewerOrigin = origin,
) {
  const unexpectedRequests: string[] = []
  const dataHeaders: Record<string, string>[] = []
  await page.route("**/*", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === viewerOrigin && request.method() === "GET") {
      if (url.pathname === `${scenePath}/data`) {
        dataHeaders.push(await request.allHeaders())
        const scene = currentScene()
        if (scene) return route.fulfill({ json: scene })
        return route.fulfill({ status: 404 })
      }
      if (url.pathname === scenePath || url.pathname.startsWith("/assets/")) {
        const file = files.get(url.pathname === scenePath ? "/three.html" : url.pathname)
        if (file) {
          return route.fulfill({
            ...file,
            headers: {
              "content-security-policy":
                "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src 'self'",
            },
          })
        }
      }
    }
    unexpectedRequests.push(request.url())
    await route.abort()
  })
  return { dataHeaders, unexpectedRequests }
}

const cameraControls = (page: Page) => page.getByRole("toolbar", { name: "Camera controls" })

function sceneFrame(canvas: Locator, path?: string) {
  return canvas.screenshot({
    path,
    scale: "css",
    style:
      "#scene-info, #scene-controls { opacity: 0 !important; } canvas { outline: none !important; }",
  })
}

test("fills the viewport, supports drag and keyboard controls, and reloads edits", async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 800 })
  await context.addCookies([{ name: "test-session", value: "not-for-scene-data", url: origin }])
  let current = cabin
  const { dataHeaders, unexpectedRequests } = await serveViewer(page, () => current)
  await page.goto(scenePath)

  await expect(page).toHaveTitle(`${title} | Sumire`)
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow")
  expect(dataHeaders).toHaveLength(1)
  expect(dataHeaders[0]).not.toHaveProperty("cookie")

  const canvas = page.locator("canvas")
  const info = page.getByRole("button", { name: "Scene information" })
  const panel = page.locator("#scene-info")
  const bounds = { x: 0, y: 0, width: 1440, height: 800 }
  await expect(canvas).toBeVisible()
  expect(await canvas.boundingBox()).toEqual(bounds)
  await expect(canvas).toHaveCSS("border-radius", "0px")
  await expect(canvas).toHaveAccessibleDescription(/A red gable roof.*right-button drag.*Shift/)
  await expect(panel).toBeHidden()
  const toolbar = cameraControls(page)
  await expect(toolbar).toBeVisible()
  await expect(toolbar.getByRole("button")).toHaveText(["Zoom in", "Zoom out", "Reset view"])
  await expect(page.getByRole("button")).toHaveCount(4)
  await page.keyboard.press("Tab")
  await expect(canvas).toBeFocused()
  const screenshot = () => sceneFrame(canvas)
  const initial = await screenshot()
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width / 2 + 38, bounds.y + bounds.height / 2 + 24)
  await page.mouse.up()
  const dragged = await screenshot()
  expect(dragged.equals(initial)).toBe(false)

  await page.keyboard.press("ArrowLeft")
  const orbited = await screenshot()
  expect(orbited.equals(dragged)).toBe(false)

  await page.mouse.move(bounds.width / 2, bounds.height / 2)
  await page.mouse.down({ button: "right" })
  await page.mouse.move(bounds.width / 2 + 38, bounds.height / 2 + 24)
  await page.mouse.up({ button: "right" })
  const panned = await screenshot()
  expect(panned.equals(orbited)).toBe(false)

  await page.keyboard.press("Shift+ArrowUp")
  const keyboardPanned = await screenshot()
  expect(keyboardPanned.equals(panned)).toBe(false)

  await page.keyboard.press("Tab")
  await expect(info).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(panel).toBeVisible()
  await expect(panel).toHaveCSS("background-color", "rgb(255, 254, 250)")
  expect((await contrast(page.locator("#view-help"))).text).toBeGreaterThanOrEqual(4.5)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(title)
  await expect(page.getByText(description, { exact: true })).toBeVisible()
  await expect(page.locator("header img, header strong")).toHaveCount(0)
  expect(await canvas.boundingBox()).toEqual(bounds)
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
  await expect(info).toBeFocused()

  await page.keyboard.press("Tab")
  await expect(toolbar.getByRole("button", { name: "Zoom in" })).toBeFocused()
  await page.keyboard.press("ArrowLeft")
  await expect(toolbar.getByRole("button", { name: "Reset view" })).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(toolbar.getByRole("button", { name: "Zoom in" })).toBeFocused()
  await page.keyboard.press("Enter")
  const zoomed = await screenshot()
  expect(zoomed.equals(keyboardPanned)).toBe(false)
  await page.keyboard.press("Tab")
  await expect(toolbar.getByRole("button", { name: "Zoom out" })).toBeFocused()
  await page.keyboard.press("Enter")
  expect((await screenshot()).equals(zoomed)).toBe(false)
  await page.keyboard.press("Tab")
  await expect(toolbar.getByRole("button", { name: "Reset view" })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(panel).toBeHidden()
  await canvas.focus()
  expect((await screenshot()).equals(initial)).toBe(true)

  current = {
    ...cabin,
    description: "Now with a blue roof.",
    objects: cabin.objects.map((object) =>
      object.shape === "roof" ? { ...object, color: "#145ac8" } : object,
    ),
  }
  await page.reload()
  await expect(canvas).toHaveAccessibleDescription(/Now with a blue roof/)
  expect((await screenshot()).equals(initial)).toBe(false)
  expect(dataHeaders).toHaveLength(2)
  expect(dataHeaders[1]).not.toHaveProperty("cookie")
  expect(unexpectedRequests).toEqual([])

  const drawingWidth = () => canvas.evaluate((element: HTMLCanvasElement) => element.width)
  const oldWidth = await drawingWidth()
  await page.setViewportSize({ width: 320, height: 650 })
  await expect.poll(drawingWidth).toBeLessThan(oldWidth)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  const pixels = await canvas.evaluate((element: HTMLCanvasElement) => ({
    ratio: element.width / element.clientWidth,
    area: element.width * element.height,
  }))
  expect(pixels.ratio).toBeGreaterThan(1)
  expect(pixels.ratio).toBeLessThanOrEqual(2)
  expect(pixels.area).toBeLessThanOrEqual(4_000_000)
  expect(await canvas.boundingBox()).toEqual({ x: 0, y: 0, width: 320, height: 650 })
  await expect(panel).toBeHidden()
  await expect(toolbar).toBeInViewport({ ratio: 1 })
  const infoBox = await info.boundingBox()
  if (!infoBox) throw new Error("Missing scene information button")
  for (const button of await toolbar.getByRole("button").all()) {
    const box = await button.boundingBox()
    if (!box) throw new Error("Missing camera control")
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(box.width).toBeGreaterThanOrEqual(44)
    expect(box.x + box.width).toBeLessThan(infoBox.x)
    expect(box.y + box.height).toBeLessThan(80)
    expect((await contrast(button)).text).toBeGreaterThanOrEqual(4.5)
  }
  await info.click()
  await expect(panel).toBeVisible()
  await expect(toolbar.getByRole("button", { name: "Reset view" })).toBeVisible()
})

test("resets the view with a middle click and still zooms with the wheel", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 })
  await serveViewer(page, () => cabin)
  await page.goto(scenePath)
  const canvas = page.locator("canvas")
  await expect(canvas).toBeVisible()
  await expect(canvas).toHaveAccessibleDescription(/middle mouse button to reset the view/)
  await page.keyboard.press("Tab")
  await expect(canvas).toBeFocused()
  const frame = () => sceneFrame(canvas)
  const initial = await frame()

  await page.mouse.move(400, 300)
  await page.mouse.down({ button: "middle" })
  await page.mouse.move(400, 350)
  expect((await frame()).equals(initial)).toBe(true)
  await page.mouse.up({ button: "middle" })

  await canvas.press("ArrowLeft")
  await canvas.press("Shift+ArrowUp")
  const moved = await frame()
  expect(moved.equals(initial)).toBe(false)
  await page.mouse.wheel(0, -150)
  await expect.poll(async () => (await frame()).equals(moved)).toBe(false)

  await page.mouse.click(400, 300, { button: "middle" })
  expect((await frame()).equals(initial)).toBe(true)
})

test("opens and dismisses scene information without native popovers", async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "popover")
  })
  await serveViewer(page, () => cabin)
  await page.goto(scenePath)
  const info = page.getByRole("button", { name: "Scene information" })
  const panel = page.locator("#scene-info")
  await expect(panel).toBeHidden()
  await info.click()
  await expect(info).toHaveAttribute("aria-expanded", "true")
  await expect(panel).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
  await expect(info).toHaveAttribute("aria-expanded", "false")
  await expect(info).toBeFocused()
})

test("keeps the description visible when WebGL 2 is unavailable", async ({ page }) => {
  await serveViewer(page, () => ({ ...cabin, light: undefined }))
  await page.addInitScript(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", { value: () => null })
  })
  await page.goto(scenePath)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(title)
  await expect(page.getByText(description, { exact: true })).toBeVisible()
  await expect(page.getByRole("status")).toContainText("WebGL 2, which is unavailable")
  await expect(page.locator("canvas")).toBeHidden()
  await expect(page.getByRole("button", { name: "Scene information" })).toBeHidden()
  await expect(cameraControls(page)).toBeHidden()
})

test("shows unavailable when the public data endpoint returns 404", async ({ page }) => {
  await serveViewer(page, () => undefined)
  await page.goto(scenePath)
  await expect(page.getByRole("status")).toHaveText("This scene is not available.")
  await expect(page.locator("canvas")).toBeHidden()
  await expect(cameraControls(page)).toBeHidden()
})

test("renders extended scene features and lets reduced-motion users opt into animation", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  const extended: ThreeSceneSpec = {
    ...cabin,
    shadows: true,
    fog: { color: "#839daf", near: 20, far: 100 },
    lights: [{ type: "point", position: [2, 3, 4], color: "#ffddaa", intensity: 3 }],
    objects: [
      {
        shape: "cone",
        position: [-1, 1, 0],
        size: [2, 2, 2],
        color: "#abcdee",
        material: { model: "standard", roughness: 0.5 },
      },
      {
        shape: "torus",
        position: [1.5, 1, 0],
        size: [1, 1, 0.4],
        color: "#ff9944",
        material: { model: "physical", metalness: 0.5, clearcoat: 1 },
        spin: { axis: "y", speed: 1 },
      },
      {
        shape: "mesh",
        position: [0, 0.4, 1],
        size: [1, 1, 1],
        color: "#ffffff",
        geometry: {
          positions: [-0.5, -0.5, 0, 0.5, -0.5, 0, 0, 0.5, 0],
          indices: [0, 1, 2],
          colors: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        },
        material: { model: "basic", doubleSided: true },
      },
    ],
  }
  const { unexpectedRequests } = await serveViewer(page, () => extended)
  await page.goto(scenePath)
  const canvas = page.locator("canvas")
  await expect(canvas).toBeVisible()
  await page.getByRole("button", { name: "Scene information" }).click()
  await expect(page.locator("#scene-info")).toHaveCSS("animation-name", "none")
  const frame = () => sceneFrame(canvas)
  const play = page.getByRole("button", { name: "Play animation" })
  const pause = page.getByRole("button", { name: "Pause animation" })
  await expect(play).toBeVisible()
  const initial = await frame()
  expect((await frame()).equals(initial)).toBe(true)
  await play.click()
  await expect(pause).toBeVisible()
  await expect.poll(async () => (await frame()).equals(initial)).toBe(false)
  await pause.click()
  await expect(play).toBeVisible()
  const paused = await frame()
  expect((await frame()).equals(paused)).toBe(true)
  expect(unexpectedRequests).toEqual([])
})

test("rejects invalid scene data before requesting a WebGL context", async ({ page }) => {
  await serveViewer(page, () => ({
    ...cabin,
    objects: [
      {
        shape: "mesh",
        position: [0, 0, 0],
        size: [1, 1, 1],
        color: "#ffffff",
        geometry: { positions: [-0.5, 0, 0, 0.5, 0, 0, 0, 0.5, 0], indices: [0, 1, 3] },
      },
    ],
  }))
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string) {
      if (type === "webgl2") document.documentElement.dataset.webglRequested = "true"
      return Reflect.apply(getContext, this, [type])
    } as typeof getContext
  })
  await page.goto(scenePath)
  await expect(page.getByRole("status")).toContainText("Could not load this scene")
  await expect(page.locator("canvas")).toBeHidden()
  await expect(page.locator("html[data-webgl-requested]")).toHaveCount(0)
  await expect(cameraControls(page)).toBeHidden()
})

test("casts a shadow even when a caster is farther from the target than the authored light", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 })
  const scene: ThreeSceneSpec = {
    ...cabin,
    camera: { position: [6, 5, 8], target: [0, 0, 0] },
    light: { ambient: 0.6, directional: 2, position: [0.2, 1, 0.4] },
    objects: [
      { shape: "box", position: [0, -0.55, 0], size: [8, 0.1, 8], color: "#bac79f" },
      { shape: "box", position: [0, 1.8, 0], size: [1.5, 1, 1.5], color: "#bf342f" },
    ],
  }
  await serveViewer(page, () => scene)
  const canvas = page.locator("canvas")
  await page.goto(scenePath)
  await expect(canvas).toBeVisible()
  const unshadowed = await canvas.screenshot({ scale: "css" })
  scene.shadows = true
  await page.reload()
  await expect(canvas).toBeVisible()
  expect((await canvas.screenshot({ scale: "css" })).equals(unshadowed)).toBe(false)
})

test("captures the Fuji terrain with its ridges and snow line", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1000, height: 750 })
  const { unexpectedRequests } = await serveViewer(page, () => mountFuji)
  await page.goto(scenePath)
  const canvas = page.locator("canvas")
  await expect(canvas).toBeVisible()
  await canvas.screenshot({ path: testInfo.outputPath("mount-fuji.png"), scale: "css" })
  expect(unexpectedRequests).toEqual([])
})

const viewerOrigin = "https://viewer.example"
const url = viewerOrigin + scenePath

function projectHeaders(prefix: string) {
  return {
    "Content-Security-Policy":
      `default-src 'none'; sandbox allow-scripts; frame-ancestors ${viewerOrigin}; ` +
      `script-src ${prefix}; style-src ${prefix}; img-src ${prefix}; connect-src ${prefix}`,
    "Referrer-Policy": "no-referrer",
    "Access-Control-Allow-Origin": "*",
    "Cross-Origin-Resource-Policy": "cross-origin",
  }
}

test("runs same-host project modules and assets in an opaque frame before rendering the drawing", async ({
  page,
}) => {
  const { unexpectedRequests } = await serveViewer(page, () => undefined, viewerOrigin)
  await page.context().addCookies([{ name: "session", value: "private", url: viewerOrigin }])
  await page.route(`${url}/data`, (route) =>
    route.fulfill({
      json: cabin,
      headers: {
        "X-Sumire-Live": "1",
        "X-Sumire-Revision": "3",
        "X-Sumire-Project-Revision": "7",
      },
    }),
  )
  await page.route(`${url}/live`, (route) =>
    route.fulfill({ json: { revision: 3, projectRevision: 7 } }),
  )
  const prefix = `${url}/project/7/`
  const assets = [
    [
      "index.html",
      "text/html",
      `<!doctype html><link rel="stylesheet" href="./style.css">
       <h1></h1><img alt="Texture" src="./assets/image.svg">
       <script type="module" src="./main.js"></script>`,
    ],
    [
      "main.js",
      "text/javascript",
      `import { name } from "./lib/scene.js"
       const model = await fetch("./assets/model.json").then(response => response.json())
       const heading = document.querySelector("h1")
       heading.textContent = name + " " + model.version
       heading.dataset.origin = self.origin
       try {
         heading.dataset.parent = parent.document.title
       } catch (error) {
         heading.dataset.parent = error.name
       }`,
    ],
    ["lib/scene.js", "text/javascript", 'export const name = "Project"'],
    ["assets/model.json", "application/json", '{"version":7}'],
    [
      "assets/image.svg",
      "image/svg+xml",
      '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"/>',
    ],
    ["style.css", "text/css", "h1 { color: #123456 }"],
  ] as const
  for (const [path, contentType, body] of assets) {
    await page.route(prefix + path, async (route) => {
      const headers = await route.request().allHeaders()
      expect.soft(headers, path).not.toHaveProperty("referer")
      // Playwright intercepts iframe navigation before Chromium strips its credentials.
      if (path !== "index.html") expect.soft(headers, path).not.toHaveProperty("cookie")
      await route.fulfill({ contentType, body, headers: projectHeaders(prefix) })
    })
  }
  await page.goto(url)
  const frame = page.locator("iframe")
  await expect(frame).toHaveAttribute("src", `${scenePath}/project/7/index.html`)
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts")
  await expect(frame).toHaveAttribute("referrerpolicy", "no-referrer")
  await expect(frame).toHaveJSProperty("credentialless", true)
  await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute(
    "content",
    "frame-src 'self'",
  )
  const heading = frame.contentFrame().getByRole("heading")
  await expect(heading).toHaveText("Project 7")
  await expect(heading).toHaveAttribute("data-origin", "null")
  await expect(heading).toHaveAttribute("data-parent", "SecurityError")
  await expect(heading).toHaveCSS("color", "rgb(18, 52, 86)")
  await expect(frame.contentFrame().getByRole("img")).toHaveJSProperty("naturalWidth", 12)
  await expect(page).toHaveURL(url)
  await expect(page.locator("a")).toHaveCount(0)
  const canvas = page.locator("#scene-view")
  await expect(canvas).not.toHaveAttribute("data-engine")
  await page.getByRole("button", { name: "Show drawing" }).click()
  await expect(canvas).toBeVisible()
  await expect(canvas).toHaveAttribute("data-engine", /three/i)
  expect(unexpectedRequests).toEqual([])
})

test("two anonymous viewers follow live stages, recover and stop on withdrawal", async ({
  page: desktop,
  browser,
}, testInfo) => {
  test.setTimeout(60_000)
  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  })
  const mobile = await mobileContext.newPage()
  await desktop.setViewportSize({ width: 960, height: 640 })
  const viewers = [desktop, mobile]
  let revision = 1
  let projectRevision: number | undefined
  let offline = false
  let withdrawn = false
  const base: ThreeSceneSpec["objects"][number] = {
    shape: "cylinder",
    position: [0, -0.3, 0],
    size: [6, 0.6, 6],
    color: "#779557",
  }
  const trunk: ThreeSceneSpec["objects"][number] = {
    shape: "box",
    position: [2, 1.1, 1.3],
    size: [0.5, 2.2, 0.5],
    color: "#795239",
    spin: { axis: "y", speed: 1 },
  }
  const blank: ThreeSceneSpec = {
    title: "3D Canvas",
    description: "",
    background: "#fafbfc",
    camera: { position: [4, 3, 6], target: [0, 0, 0] },
    objects: [],
  }
  let stage: ThreeSceneSpec = {
    ...cabin,
    title: "Foundation",
    description: "A building site",
    objects: [base, trunk],
  }
  const requests = new Map<Page, string[]>()
  const unexpected: string[] = []
  const start = performance.now()
  const timeline: { stage: string; elapsedMs: number }[] = []
  async function visit(page: Page) {
    const { unexpectedRequests } = await serveViewer(page, () => undefined, viewerOrigin)
    const calls: string[] = []
    requests.set(page, calls)
    await page.route(`${url}/project/*/index.html`, async (route) => {
      calls.push(route.request().url().slice(url.length))
      expect(await route.request().headerValue("referer")).toBeNull()
      const prefix = new URL(".", route.request().url()).href
      await route.fulfill({
        contentType: "text/html",
        headers: projectHeaders(prefix),
        body: `<h1>Build ${prefix.split("/").at(-2)}</h1>`,
      })
    })
    await page.route(`${url}/*`, async (route) => {
      const request = route.request()
      const endpoint = request.url().slice(url.length)
      calls.push(endpoint)
      const headers = await request.allHeaders()
      if (request.method() !== "GET" || headers.cookie || headers.referer) unexpected.push(endpoint)
      if (withdrawn) return route.fulfill({ status: 404 })
      if (offline) return route.abort("internetdisconnected")
      if (endpoint === "/live") return route.fulfill({ json: { revision, projectRevision } })
      if (endpoint !== "/data") unexpected.push(endpoint)
      return route.fulfill({
        json: revision === 1 ? blank : stage,
        headers: {
          "X-Sumire-Live": "1",
          "X-Sumire-Revision": String(revision),
          ...(projectRevision && { "X-Sumire-Project-Revision": String(projectRevision) }),
        },
      })
    })
    await page.goto(url)
    return unexpectedRequests
  }

  async function frames(name: string) {
    const images = await Promise.all(
      viewers.map(async (page) => {
        await expect(page).toHaveTitle(`${stage.title} | Sumire`, { timeout: 10_000 })
        const canvas = page.locator("canvas")
        await expect(canvas).toBeVisible()
        expect(await canvas.boundingBox()).toEqual({ x: 0, y: 0, ...page.viewportSize() })
        expect(page.url()).toBe(url)
        return sceneFrame(
          canvas,
          testInfo.outputPath(`${page === mobile ? "mobile" : "desktop"}-${name}.png`),
        )
      }),
    )
    timeline.push({ stage: name, elapsedMs: Math.round(performance.now() - start) })
    return images
  }

  try {
    const otherRequests = await Promise.all(viewers.map(visit))
    for (const page of viewers) {
      await expect(page.getByRole("status")).toHaveText("正在創作中…")
      await expect(page.locator("#scene-info-button")).toBeHidden()
      await expect(cameraControls(page)).toBeHidden()
      await expect(page.locator("canvas")).toBeHidden()
      await expect(page.locator("canvas")).not.toHaveAttribute("data-engine")
      await page.screenshot({
        path: testInfo.outputPath(`${page === mobile ? "mobile" : "desktop"}-blank.png`),
        scale: "css",
      })
    }

    projectRevision = 1
    for (const page of viewers) {
      const frame = page.locator("iframe")
      await expect(frame.contentFrame().getByRole("heading")).toHaveText("Build 1")
      expect(await frame.boundingBox()).toEqual({ x: 0, y: 0, ...page.viewportSize() })
      await expect(page).toHaveURL(url)
      await expect(page.locator("#blank-canvas")).toBeHidden()
      await expect(page.getByRole("button")).toHaveCount(0)
      await expect(page.locator("a")).toHaveCount(0)
      await expect(page.locator("canvas")).not.toHaveAttribute("data-engine")
    }

    await mobile.route(`${url}/live`, (route) => route.abort("internetdisconnected"))
    projectRevision = 2
    const checkpoint = desktop.frameLocator("iframe").getByRole("heading")
    await expect(checkpoint).toHaveText("Build 2")
    await expect(mobile.locator("#updates-paused")).toBeVisible()
    await expect(mobile.locator("iframe")).toHaveCount(0)

    // A failed final build leaves the second checkpoint published. Do not reload its frame.
    await desktop.waitForResponse(`${url}/live`)
    await expect(checkpoint).toHaveText("Build 2")

    projectRevision = 3
    await mobile.unroute(`${url}/live`)
    for (const page of viewers) {
      const frame = page.locator("iframe")
      await expect(frame.contentFrame().getByRole("heading")).toHaveText("Build 3", {
        timeout: 10_000,
      })
      await expect(frame).toHaveAttribute("sandbox", "allow-scripts")
      await expect(page).toHaveURL(url)
      await expect(page.locator("#updates-paused")).toBeHidden()
      const builds = page === mobile ? [1, 3] : [1, 2, 3]
      expect(requests.get(page)?.filter((path) => path !== "/live")).toEqual([
        "/data",
        ...builds.map((build) => `/project/${build}/index.html`),
      ])
    }

    projectRevision = undefined
    for (const page of viewers) {
      await expect(page.getByRole("status")).toHaveText("正在創作中…")
      await expect(page.locator("iframe")).toHaveCount(0)
      await expect(page.locator("canvas")).not.toHaveAttribute("data-engine")
    }
    revision = 2
    await Promise.all(
      viewers.map(async (page) => {
        await expect(page.locator("#scene-info-button")).toBeVisible({ timeout: 10_000 })
        await expect(page.locator("#blank-canvas")).toBeHidden()
        await page.locator("#scene-info-button").click()
        await page.getByRole("button", { name: "Pause animation" }).click()
        await page.keyboard.press("Escape")
        await expect(page.getByRole("link")).toHaveCount(0)
      }),
    )
    const initial = await frames("initial")
    await desktop.locator("canvas").press("ArrowLeft")
    await desktop.keyboard.press("Shift+ArrowUp")
    await desktop.keyboard.press("+")
    const touch = await mobileContext.newCDPSession(mobile)
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: 140, y: 300 }],
    })
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: 205, y: 330 }],
    })
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    const moved = await frames("foundation")
    for (const [i, image] of moved.entries()) expect(initial[i]?.equals(image)).toBe(false)

    stage = { ...stage, title: "Outline", objects: [base, ...cabin.objects.slice(0, 2)] }
    revision = 3
    const outline = await frames("outline")
    for (const [i, image] of outline.entries()) expect(moved[i]?.equals(image)).toBe(false)

    // Compare the rendered area above the retry notice, not the changing notice itself.
    const visibleScene = (page: Page) => {
      const viewport = page.viewportSize()
      if (!viewport) throw new Error("Missing viewport")
      return page.screenshot({
        scale: "css",
        clip: { x: 0, y: 0, width: viewport.width, height: viewport.height - 100 },
      })
    }
    const lastGood = await Promise.all(viewers.map(visibleScene))
    offline = true
    for (const page of viewers) {
      await expect(page.getByRole("status")).toContainText("Live updates paused")
      await expect(cameraControls(page)).toBeVisible()
      await expect(page.locator("canvas")).toBeVisible()
    }
    const interrupted = await Promise.all(viewers.map(visibleScene))
    for (const [i, image] of interrupted.entries()) expect(lastGood[i]?.equals(image)).toBe(true)
    await desktop.screenshot({ path: testInfo.outputPath("desktop-paused.png"), scale: "css" })
    offline = false
    stage = {
      ...stage,
      title: "Details",
      objects: [
        base,
        ...cabin.objects,
        trunk,
        { shape: "cone", position: [2, 2.3, 1.3], size: [1.7, 2.4, 1.7], color: "#255e44" },
      ],
    }
    revision = 4
    const details = await frames("details")
    for (const [i, image] of details.entries()) expect(outline[i]?.equals(image)).toBe(false)
    for (const page of viewers) {
      await expect(page.getByRole("status")).toHaveCount(0)
      await expect(page.locator("#toggle-motion")).toHaveText("Play animation")
      await expect(page.getByRole("link")).toHaveCount(0)
    }

    stage = {
      ...stage,
      title: "New authored camera",
      camera: { position: [0, 8, -6], target: [0, 1.2, 0] },
    }
    revision = 5
    const unchanged = await frames("preserved-view")
    for (const [i, image] of unchanged.entries()) expect(details[i]?.equals(image)).toBe(true)

    projectRevision = 1
    for (const page of viewers) {
      const frame = page.locator("iframe")
      await expect(frame).toHaveAttribute("sandbox", "allow-scripts")
      await expect(frame.contentFrame().getByRole("heading")).toHaveText("Build 1")
      await expect(page.locator("a")).toHaveCount(0)
      await expect(page.locator("canvas")).toBeHidden()
      await expect(cameraControls(page)).toBeHidden()
      await page.getByRole("button", { name: "Show drawing" }).click()
      await expect(frame).toHaveCount(0)
      await expect(page.locator("canvas")).toBeVisible()
      await expect(cameraControls(page)).toBeVisible()
      await page.getByRole("button", { name: "Show project" }).click()
      await expect(cameraControls(page)).toBeHidden()
      await expect(frame.contentFrame().getByRole("heading")).toHaveText("Build 1")
      expect(requests.get(page)?.filter((x) => x === "/data")).toHaveLength(5)
    }
    projectRevision = 2
    for (const page of viewers) {
      await expect(page.frameLocator("iframe").getByRole("heading")).toHaveText("Build 2")
    }
    await mobile.screenshot({ path: testInfo.outputPath("mobile-published.png"), scale: "css" })
    await mobile.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
    )
    const suspendedCount = requests.get(mobile)?.length
    projectRevision = undefined
    await expect(desktop.locator("iframe")).toHaveCount(0)
    await expect(desktop.locator("canvas")).toBeVisible()
    expect(requests.get(mobile)?.length).toBe(suspendedCount)
    withdrawn = true
    await mobile.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
    )
    await expect(mobile.locator("canvas")).toBeHidden()
    await mobile.locator("canvas").dispatchEvent("webglcontextrestored")
    const fresh = await mobileContext.newPage()
    await visit(fresh)
    for (const page of [...viewers, fresh]) {
      await expect(page.getByRole("status")).toHaveText("This scene is not available.")
      await expect(page.locator("canvas")).toBeHidden()
      await expect(page.locator("#toggle-project")).toBeHidden()
      await expect(cameraControls(page)).toBeHidden()
      await expect(page.locator("iframe")).toHaveCount(0)
      await expect(page.locator("#scene-description")).toBeEmpty()
      await expect(page).toHaveTitle("3D scene | Sumire")
    }
    expect(unexpected).toEqual([])
    expect(otherRequests.flat()).toEqual([])
    await writeFile(testInfo.outputPath("live-stages.json"), JSON.stringify(timeline, null, 2))
  } finally {
    await mobileContext.close()
  }
})

test.describe("mobile viewer", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  })

  test("captures the garden composition and responds to touch camera and playback controls", async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    const scene: ThreeSceneSpec = {
      ...gardenPhoto,
      objects: gardenPhoto.objects.map((object) =>
        object.shape === "capsule" ? { ...object, spin: { axis: "y", speed: 0.5 } } : object,
      ),
    }
    const { unexpectedRequests } = await serveViewer(page, () => scene)
    await page.goto(scenePath)
    const canvas = page.locator("canvas")
    await expect(canvas).toBeVisible()
    const bounds = { x: 0, y: 0, width: 390, height: 844 }
    expect(await canvas.boundingBox()).toEqual(bounds)
    const initial = await sceneFrame(canvas, testInfo.outputPath("garden-photo-mobile.png"))
    const touch = await page.context().newCDPSession(page)
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        { x: 120, y: 350, id: 1 },
        { x: 240, y: 350, id: 2 },
      ],
    })
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        { x: 165, y: 380, id: 1 },
        { x: 285, y: 380, id: 2 },
      ],
    })
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    const panned = await sceneFrame(canvas)
    expect(panned.equals(initial)).toBe(false)

    const panel = page.locator("#scene-info")
    await expect(panel).toBeHidden()
    // Move the touch highlight off the toolbar before comparing rendered frames.
    await cameraControls(page).getByRole("button", { name: "Zoom in" }).tap()
    await canvas.tap({ position: { x: 20, y: 820 } })
    expect((await sceneFrame(canvas)).equals(panned)).toBe(false)
    await cameraControls(page).getByRole("button", { name: "Reset view" }).tap()
    await canvas.tap({ position: { x: 20, y: 820 } })
    await expect.poll(async () => (await sceneFrame(canvas)).equals(initial)).toBe(true)
    await page.getByRole("button", { name: "Scene information" }).tap()
    await expect(panel).toBeVisible()
    expect(await canvas.boundingBox()).toEqual(bounds)
    await page.getByRole("button", { name: "Play animation" }).tap()
    await page.getByRole("button", { name: "Pause animation" }).tap()
    await expect(page.getByRole("button", { name: "Play animation" })).toBeVisible()
    await canvas.tap({ position: { x: 20, y: 820 } })
    await expect(panel).toBeHidden()
    expect(unexpectedRequests).toEqual([])
  })
})
