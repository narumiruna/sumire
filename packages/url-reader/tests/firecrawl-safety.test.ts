import { afterEach, describe, expect, it, vi } from "vitest"

import { UrlContentClient } from "../src/client.js"
import { LoaderTimeoutError } from "../src/core/errors.js"
import type { ResourceProvider } from "../src/core/resources.js"
import { FirecrawlLoader, MAX_FIRECRAWL_BYTES } from "../src/loaders/firecrawl.js"

function loader(response: Response, timeoutMs = 1_000) {
  return new FirecrawlLoader({
    apiKey: "test-key",
    timeoutMs,
    resources: {
      fetch: async () => response,
      validateUrl: async (target: string | URL) => {
        const url = new URL(target)
        if (url.hostname === "127.0.0.1") throw new Error("Private URL target")
        return url
      },
    } as unknown as ResourceProvider,
  })
}

afterEach(() => vi.restoreAllMocks())

describe("Firecrawl Scrape v2 request", () => {
  it.each(["resource provider", "global fetch"])("requests fresh Markdown via %s", async (path) => {
    const url = "https://example.com/article"
    const markdown = "# Article\n\nA readable result."
    await using resources =
      path === "resource provider" ? new UrlContentClient().start() : undefined
    const fetch = vi
      .spyOn(resources ?? globalThis, "fetch")
      .mockResolvedValue(Response.json({ success: true, data: { markdown } }))

    const loader = new FirecrawlLoader({ apiKey: "test-key", timeoutMs: 12_000, resources })
    await expect(loader.load(url)).resolves.toBe(markdown)

    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "https://api.firecrawl.dev/v2/scrape",
      expect.objectContaining({ method: "POST", signal: expect.any(AbortSignal) }),
    )
    const init = fetch.mock.calls[0]?.[1]
    const headers = new Headers(init?.headers)
    expect(headers.get("Authorization")).toBe("Bearer test-key")
    expect(headers.get("Content-Type")).toBe("application/json")
    expect(JSON.parse(String(init?.body))).toEqual({
      url,
      formats: ["markdown"],
      timeout: 12_000,
      maxAge: 0,
    })
  })
})

describe("Firecrawl result safety", () => {
  it("rejects a response declaring more than the byte limit", async () => {
    await expect(
      loader(
        new Response("{}", { headers: { "content-length": String(MAX_FIRECRAWL_BYTES + 1) } }),
      ).load("https://example.com"),
    ).rejects.toThrow("Firecrawl request failed")
  })

  it("enforces the streamed byte limit even without size metadata", async () => {
    const cancel = vi.fn()
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(MAX_FIRECRAWL_BYTES + 1))
        },
        cancel,
      }),
    )
    await expect(loader(response).load("https://example.com")).rejects.toThrow(
      "Firecrawl request failed",
    )
    expect(cancel).toHaveBeenCalledOnce()
  })

  it("cancels a stalled response body at the request deadline", async () => {
    const cancel = vi.fn()
    const response = new Response(new ReadableStream({ cancel }))
    await expect(loader(response, 5).load("https://example.com")).rejects.toBeInstanceOf(
      LoaderTimeoutError,
    )
    expect(cancel).toHaveBeenCalledOnce()
    expect(response.body?.locked).toBe(false)
  })

  it("cancels unsuccessful API response bodies", async () => {
    const cancel = vi.fn()
    const response = new Response(new ReadableStream({ cancel }), { status: 503 })
    await expect(loader(response).load("https://example.com")).rejects.toThrow(
      "Firecrawl API returned HTTP 503",
    )
    expect(cancel).toHaveBeenCalledOnce()
  })

  it.each([null, [], "unexpected"])("rejects an invalid API envelope: %j", async (payload) => {
    await expect(loader(Response.json(payload)).load("https://example.com")).rejects.toThrow(
      "invalid response envelope",
    )
  })

  it("rejects reported private final targets", async () => {
    const response = Response.json({
      success: true,
      data: { markdown: "Article", metadata: { url: "http://127.0.0.1/private" } },
    })
    await expect(loader(response).load("https://example.com")).rejects.toThrow("unsafe final URL")
  })

  it("rejects a reported HTTP final target under an HTTPS-only client policy", async () => {
    await using client = new UrlContentClient({
      allowedSchemes: new Set(["https"]),
      resolve: async () => [{ address: "8.8.8.8", family: 4 }],
      fetchImplementation: async () =>
        Response.json({
          success: true,
          data: { markdown: "Article", metadata: { url: "http://8.8.8.8/final" } },
        }),
    }).start()
    await expect(
      new FirecrawlLoader({ apiKey: "test-key", resources: client }).load(
        "https://example.com/start",
      ),
    ).rejects.toThrow("unsafe final URL")
  })

  it("rejects challenge headings rather than accepting nonempty error pages", async () => {
    const response = Response.json({
      success: true,
      data: { markdown: "# Just a moment...\nChecking your browser" },
    })
    await expect(loader(response).load("https://example.com")).rejects.toThrow(
      "blocked or empty content",
    )
  })
})
