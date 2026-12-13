import { createReadStream } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { setTimeout } from "node:timers/promises"
import { chromium } from "playwright-core"

const { files, views, maxBytes, csp } = JSON.parse(process.argv[2])
const routes = new Map(files.map(([file, mime]) => [`/v/1/${file}`, { file, mime }]))
const server = createServer((request, response) => {
  const entry = routes.get(request.url)
  if (!entry || !["GET", "HEAD"].includes(request.method)) {
    response.writeHead(404).end()
    return
  }
  response.setHeader("Content-Type", entry.mime)
  response.setHeader("Content-Security-Policy", csp)
  response.setHeader("X-Content-Type-Options", "nosniff")
  response.setHeader("Cache-Control", "no-store")
  if (request.method === "HEAD") {
    response.end()
    return
  }
  const stream = createReadStream(`/artifact/${entry.file}`)
  stream.on("error", () => response.destroy())
  response.on("close", () => stream.destroy())
  stream.pipe(response)
})
await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject))
const origin = `http://127.0.0.1:${server.address().port}`
const entry = `${origin}/v/1/index.html`
let bytes = 0

class PreviewError extends Error {
  constructor(code) {
    super("Preview failed")
    this.code = code
  }
}

function inspectPage() {
  let rendered = false
  let blocked = ""
  let paused = false
  const requestFrame = window.requestAnimationFrame.bind(window)
  // Stop repeating expensive draws only once the page and visible frame are ready.
  // Wrap callbacks at registration so even an already queued loop can be paused.
  window.requestAnimationFrame = (callback) =>
    requestFrame((time) => {
      if (!paused) callback.call(window, time)
    })
  Object.defineProperty(window, "__sumirePreview", {
    get: () => ({
      rendered,
      blocked,
      pause: () => {
        paused = true
      },
    }),
  })
  addEventListener("securitypolicyviolation", (event) => {
    // Chromium does not issue a request for CSP violations.
    const url = URL.parse(event.blockedURI, location.href)
    if (
      url &&
      ["http:", "https:", "ws:", "wss:"].includes(url.protocol) &&
      url.origin !== location.origin
    ) {
      blocked = "network"
    } else if (!blocked) {
      blocked = "policy"
    }
  })
  // A framebuffer query can stall the software GPU. Recheck an offscreen
  // target only after a bind, not once per mesh in a postprocessing pass.
  const offscreen = new WeakSet()
  for (const prototype of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
    for (const name of ["bindFramebuffer", "deleteFramebuffer"]) {
      const change = prototype[name]
      prototype[name] = function (...args) {
        offscreen.delete(this)
        return Reflect.apply(change, this, args)
      }
    }
    for (const name of [
      "drawArrays",
      "drawElements",
      "drawRangeElements",
      "drawArraysInstanced",
      "drawElementsInstanced",
    ]) {
      const draw = Object.getOwnPropertyDescriptor(prototype, name)?.value
      if (!draw) continue
      Object.defineProperty(prototype, name, {
        configurable: true,
        writable: true,
        value(...args) {
          const result = Reflect.apply(draw, this, args)
          if (
            !rendered &&
            !offscreen.has(this) &&
            this.canvas instanceof HTMLCanvasElement &&
            this.canvas.isConnected
          ) {
            if (
              this.getParameter(this.DRAW_FRAMEBUFFER_BINDING ?? this.FRAMEBUFFER_BINDING) !== null
            ) {
              offscreen.add(this)
            } else {
              const { width, height } = this.canvas.getBoundingClientRect()
              rendered = width > 0 && height > 0
            }
          }
          return result
        },
      })
    }
  }
}

function budget(promise, ms) {
  const timer = new AbortController()
  return Promise.race([
    promise,
    setTimeout(ms, null, { signal: timer.signal, ref: false }).then(() => {
      throw new PreviewError(14)
    }),
  ]).finally(() => timer.abort())
}

let browser
try {
  process.stdout.write("browser\n")
  browser = await chromium.launch({
    headless: true,
    executablePath: "/opt/browser/chrome-headless-shell",
    timeout: 40_000,
    args: [
      "--disable-dev-shm-usage",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--js-flags=--jitless",
    ],
  })
  await mkdir("/tmp/result")
  for (const [name, viewport] of Object.entries(views)) {
    process.stdout.write(`${name}_load\n`)
    const context = await browser.newContext({ viewport, serviceWorkers: "block" })
    try {
      const failed = Promise.withResolvers()
      let failure
      const fail = (code) => {
        if (!failure) {
          failure = new PreviewError(code)
          failed.resolve(failure)
        }
      }
      await context.route("**/*", async (route) => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin !== origin) fail(13)
        else if (
          url.search ||
          !routes.has(url.pathname) ||
          !["GET", "HEAD"].includes(request.method())
        ) {
          fail(12)
        } else if (request.isNavigationRequest() && request.url() !== entry) {
          fail(10)
        } else {
          await route.continue()
          return
        }
        await route.abort()
      })
      await context.routeWebSocket("**/*", (socket) => {
        fail(13)
        return socket.close()
      })
      await context.addInitScript(inspectPage)
      const page = await context.newPage()
      page.on("pageerror", () => fail(10))
      page.on("requestfailed", (request) => {
        // Chromium can emit this event when CSP blocks a request before routing it.
        fail(new URL(request.url()).origin === origin ? 12 : 13)
      })
      page.on("response", (response) => {
        if (!response.ok()) fail(12)
      })
      try {
        await page.goto(entry, { waitUntil: "commit", timeout: 35_000 })
        process.stdout.write(`${name}_frame\n`)
        await Promise.race([
          failed.promise.then((error) => {
            throw error
          }),
          page.waitForFunction(
            () => {
              const state = window.__sumirePreview
              return state && (state.rendered || state.blocked)
            },
            null,
            { timeout: 120_000, polling: 100 },
          ),
        ])
        process.stdout.write(`${name}_idle\n`)
        await page.waitForLoadState("networkidle", { timeout: 20_000 })
        const getState = () =>
          budget(
            page.evaluate(() => {
              const { rendered, blocked, pause } = window.__sumirePreview
              if (rendered && !blocked) pause()
              return { rendered, blocked }
            }),
            10_000,
          )
        const assertFrame = ({ rendered, blocked }) => {
          if (blocked === "network") throw new PreviewError(13)
          if (failure) throw failure
          if (!rendered || blocked) throw new PreviewError(10)
        }
        assertFrame(await getState())
        process.stdout.write(`${name}_capture\n`)
        const cdp = await context.newCDPSession(page)
        // Surface screenshots can stall on SwiftShader under QEMU TCG.
        const { data } = await budget(
          cdp.send("Page.captureScreenshot", {
            format: "png",
            fromSurface: false,
          }),
          35_000,
        )
        assertFrame(await getState())
        if (data.length > 4 * Math.ceil((maxBytes - bytes) / 3)) throw new PreviewError(11)
        const png = Buffer.from(data, "base64")
        bytes += png.length
        if (bytes > maxBytes) throw new PreviewError(11)
        await writeFile(`/tmp/result/${name}.png`, png)
      } catch (error) {
        throw error instanceof PreviewError ? error : (failure ?? error)
      }
    } finally {
      await context.close()
    }
  }
  process.stdout.write("browser_close\n")
  await writeFile("/tmp/result/browser-version", browser.version())
} catch (error) {
  process.exitCode =
    error instanceof PreviewError
      ? error.code
      : error.name === "TimeoutError"
        ? 14
        : browser
          ? 10
          : 15
} finally {
  await browser?.close()
  server.closeAllConnections()
  server.close()
}
