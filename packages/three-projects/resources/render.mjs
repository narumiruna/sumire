import { createReadStream } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { setTimeout } from "node:timers/promises"
import { chromium } from "playwright-core"

const { files, views, maxBytes, csp } = JSON.parse(process.argv[2])
const native = process.argv.at(-1) === "--native"
const artifact = native ? `${process.cwd()}/input` : "/artifact"
const resultDir = native ? `${process.cwd()}/result` : "/tmp/result"
const routes = new Map(files.map(([file, mime]) => [`/v/1/${file}`, { file, mime }]))
const server = createServer((request, response) => {
  const entry = routes.get(request.url)
  if (!entry || !["GET", "HEAD"].includes(request.method)) {
    response.writeHead(404).end()
    return
  }
  response.setHeader("Content-Type", entry.mime)
  response.setHeader("Content-Security-Policy", csp)
  response.setHeader("Access-Control-Allow-Origin", "*")
  response.setHeader("X-Content-Type-Options", "nosniff")
  response.setHeader("Cache-Control", "no-store")
  if (request.method === "HEAD") {
    response.end()
    return
  }
  const stream = createReadStream(`${artifact}/${entry.file}`)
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

function inspectPage(fileCount) {
  // The default Chromium resource timing buffer stops counting after 250
  // loads. Keep later assets visible to the frame throttle too.
  if (fileCount > 250) performance.setResourceTimingBufferSize(fileCount)
  let webgl = false
  const getContext = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (...args) {
    const context = Reflect.apply(getContext, this, args)
    if (context instanceof WebGLRenderingContext || context instanceof WebGL2RenderingContext)
      webgl = true
    return context
  }
  let rendered = false
  let blocked = ""
  let paused = false
  const requestFrame = window.requestAnimationFrame.bind(window)
  const cancelFrame = window.cancelAnimationFrame.bind(window)
  const seen = new WeakSet()
  const deferred = new Map()
  let frameStart = performance.now()
  let resumeAt = 0
  let flush = "pending"
  let resources = 0
  const loaded = () => performance.getEntriesByType("resource").length
  // Give the browser two frame costs to process input, compositor and driver
  // work after a slow draw. Never throttle initialization or a fresh callback
  // registered after the draw (e.g. a loader awaiting the next frame).
  function account() {
    const now = performance.now()
    const cost = now - frameStart
    if (cost > 100) {
      resumeAt = now + 2 * cost
      resources = loaded()
    }
  }
  window.requestAnimationFrame = (callback) => {
    const repeat = !rendered || seen.has(callback)
    seen.add(callback)
    function run(time) {
      deferred.delete(id)
      if (paused) return
      // A newly completed asset also releases a deferred render loop.
      if (repeat && flush !== "running" && performance.now() < resumeAt && loaded() === resources) {
        deferred.set(id, requestFrame(run))
        return
      }
      frameStart = performance.now()
      callback.call(window, time)
      if (rendered) account()
    }
    const id = requestFrame(run)
    return id
  }
  window.cancelAnimationFrame = (id) => {
    cancelFrame(deferred.get(id) ?? id)
    deferred.delete(id)
  }
  Object.defineProperty(window, "__sumirePreview", {
    get: () => ({
      webgl,
      rendered,
      blocked,
      paused,
      // On the first pass, let queued callbacks replace a loading frame.
      // They run before our barrier. Restore throttling before the next
      // frame so a recurring loop cannot keep the preview busy.
      settle: () =>
        new Promise((resolve) => {
          if (flush === "pending") flush = "running"
          requestFrame(() => {
            flush = "done"
            requestFrame(resolve)
          })
        }),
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
              // Initial renders can run outside a callback (including a
              // microtask after awaiting rAF). Account for the entire draw.
              if (rendered) queueMicrotask(account)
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

function kind(request) {
  const type = request.resourceType()
  if (type === "stylesheet") return "style"
  if (["image", "script", "font"].includes(type)) return type
  const path = new URL(request.url()).pathname
  if (/\.(glb|gltf|obj|fbx)$/iu.test(path)) return "model"
  if (/\.(png|webp|jpe?g|gif|avif)$/iu.test(path)) return "image"
  return "other"
}

// Fixed vocabulary only. No page messages, URLs or error strings on stdout.
function observe(name) {
  let requests = 0
  let pending = 0
  let failed = 0
  let drained
  let asset
  const errors = new WeakSet()
  return {
    ready: "-",
    snapshot() {
      return { requests, pending }
    },
    asset(request, reason) {
      asset ??= [request ? kind(request) : "other", reason]
    },
    async drain(until) {
      while (pending > 0) {
        const remaining = until - performance.now()
        if (remaining <= 0) throw new PreviewError(14)
        await budget(drained.promise, remaining)
      }
    },
    watch(page) {
      page.on("request", () => {
        requests++
        if (!pending++) drained = Promise.withResolvers()
      })
      const finish = () => {
        if (pending > 0 && !--pending) drained.resolve()
      }
      page.on("requestfinished", finish)
      page.on("requestfailed", (request) => {
        finish()
        if (!errors.has(request)) failed++
      })
      page.on("response", (response) => {
        if (!response.ok()) {
          errors.add(response.request())
          failed++
        }
      })
    },
    mark(step) {
      const token = step.startsWith("!") ? step : `${name}_${step}`
      const fields = [
        token,
        requests,
        Math.max(0, pending),
        Math.min(failed, requests - pending),
        this.ready,
        ...(asset ?? []),
      ]
      process.stdout.write(`${fields.join(" ")}\n`)
    },
  }
}

let browser
let first
function record(error, view, cleanup = false) {
  const code =
    error instanceof PreviewError
      ? error.code
      : error.name === "TimeoutError"
        ? 14
        : cleanup || !browser
          ? 15
          : 10
  const reason =
    code === 14
      ? error instanceof PreviewError
        ? "step_timeout"
        : "page_timeout"
      : cleanup
        ? "cleanup"
        : { 10: "page", 11: "limit", 12: "asset", 13: "network", 15: "launch" }[code]
  first ??= code
  if (view) view.mark(`!${reason}`)
  else process.stdout.write(`!${reason}\n`)
}

let view
try {
  process.stdout.write("v2\n")
  browser = await chromium.launch({
    headless: true,
    executablePath: "/opt/browser/chrome-headless-shell",
    chromiumSandbox: native,
    timeout: 40_000,
    args: [
      "--disable-dev-shm-usage",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--js-flags=--jitless",
    ],
  })
  await mkdir(resultDir)
  for (const [name, viewport] of Object.entries(views)) {
    view = observe(name)
    view.mark("context")
    const context = await browser.newContext({ viewport, serviceWorkers: "block" })
    try {
      const failed = Promise.withResolvers()
      let failure
      const fail = (code, request, reason) => {
        if (reason) view.asset(request, reason)
        if (!failure) {
          failure = new PreviewError(code)
          failed.resolve(failure)
        }
      }
      await context.route("**/*", async (route) => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin !== origin) fail(13, request, "policy_blocked")
        else if (
          url.search ||
          !routes.has(url.pathname) ||
          !["GET", "HEAD"].includes(request.method())
        ) {
          fail(12, request, "not_in_manifest")
        } else if (request.isNavigationRequest() && request.url() !== entry) {
          fail(10)
        } else {
          await route.continue()
          return
        }
        await route.abort()
      })
      await context.routeWebSocket("**/*", (socket) => {
        fail(13, null, "policy_blocked")
        return socket.close()
      })
      await context.addInitScript(inspectPage, files.length)
      const page = await context.newPage()
      view.watch(page)
      page.on("pageerror", () => fail(10))
      page.on("requestfailed", (request) => {
        // Chromium can emit this event when CSP blocks a request before routing it.
        if (new URL(request.url()).origin === origin) fail(12, request, "request_failed")
        else fail(13, request, "policy_blocked")
      })
      page.on("response", (response) => {
        if (!response.ok()) fail(12, response.request(), "http_error")
      })
      try {
        view.mark("navigate")
        await page.goto(entry, { waitUntil: "commit", timeout: 35_000 })
        view.mark("webgl")
        const until = performance.now() + 120_000
        const wait = async (field) => {
          const handle = await Promise.race([
            failed.promise.then((error) => {
              throw error
            }),
            page.waitForFunction(
              (key) => {
                const state = window.__sumirePreview
                return state && (state.blocked || (state.rendered ? "v" : state[key] && "w"))
              },
              field,
              { timeout: Math.max(1, Math.ceil(until - performance.now())), polling: 100 },
            ),
          ])
          const result = await handle.jsonValue()
          if (result === "network") {
            view.asset(null, "policy_blocked")
            throw new PreviewError(13)
          }
          if (result !== "v" && result !== "w") throw new PreviewError(10)
          return result
        }
        view.ready = await wait("webgl")
        view.mark("draw")
        if (view.ready !== "v") view.ready = await wait("rendered")
        view.mark("resources")
        const idleUntil = performance.now() + 20_000
        await page.waitForLoadState("domcontentloaded", { timeout: 20_000 })
        await view.drain(idleUntil)
        view.mark("settle")
        const assertFrame = ({ rendered, blocked, paused }, expectedPause) => {
          if (failure) throw failure
          if (blocked === "network") {
            view.asset(null, "policy_blocked")
            throw new PreviewError(13)
          }
          if (!rendered || blocked || paused !== expectedPause) throw new PreviewError(10)
        }
        const readState = (action) =>
          page.evaluate(async (action) => {
            if (action === "settle") await window.__sumirePreview.settle()
            if (action === "pause") window.__sumirePreview.pause()
            const { rendered, blocked, paused } = window.__sumirePreview
            return { rendered, blocked, paused }
          }, action)
        // A lifecycle event alone can precede a loader's callback. Require
        // all observed requests to finish and the set to stay stable across
        // frame barriers, within the same deadline.
        // The loader can start a request in the last rAF microtask, before
        // Playwright receives its network event. Confirm a second stable
        // frame pair after control has returned to the browser process.
        let requests
        let stable = 0
        do {
          await view.drain(Math.min(until, performance.now() + 20_000))
          requests = view.snapshot().requests
          // The first visible frame may be a loading screen. Drawing the
          // loaded assets consumes the original frame budget, not a state read.
          const remaining = until - performance.now()
          if (remaining <= 0) throw new PreviewError(14)
          assertFrame(await budget(readState("settle"), remaining), false)
          const after = view.snapshot()
          stable = !after.pending && requests === after.requests ? stable + 1 : 0
        } while (stable < 2)
        view.mark("state")
        assertFrame(await budget(readState("state"), 10_000), false)
        if (view.snapshot().pending || requests !== view.snapshot().requests)
          throw new PreviewError(10)
        view.mark("pause")
        assertFrame(await budget(readState("pause"), 10_000), true)
        view.ready = "p"
        view.mark("capture")
        const cdp = await context.newCDPSession(page)
        // Surface screenshots can stall on SwiftShader under QEMU TCG.
        const { data } = await budget(
          cdp.send("Page.captureScreenshot", {
            format: "png",
            fromSurface: false,
          }),
          35_000,
        )
        view.mark("verify")
        assertFrame(await budget(readState("verify"), 10_000), true)
        if (view.snapshot().pending || requests !== view.snapshot().requests)
          throw new PreviewError(10)
        if (data.length > 4 * Math.ceil((maxBytes - bytes) / 3)) throw new PreviewError(11)
        const png = Buffer.from(data, "base64")
        bytes += png.length
        if (bytes > maxBytes) throw new PreviewError(11)
        await writeFile(`${resultDir}/${name}.png`, png)
      } catch (error) {
        throw failure ?? error
      }
    } catch (error) {
      record(error, view)
    } finally {
      view.mark("context_close")
      try {
        await context.close()
      } catch (error) {
        record(error, view, true)
      }
    }
    if (first) break
  }
  if (!first) await writeFile(`${resultDir}/browser-version`, browser.version())
} catch (error) {
  record(error, view)
} finally {
  if (browser) {
    process.stdout.write("browser_close\n")
    try {
      await browser.close()
    } catch (error) {
      record(error, undefined, true)
    }
  }
  if (first) process.exitCode = first
  server.closeAllConnections()
  server.close()
}
