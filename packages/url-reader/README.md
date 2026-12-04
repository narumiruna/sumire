# @narumitw/sumire-url-reader

A TypeScript and Node.js package that extracts text or Markdown from URLs and automatically chooses a source-safe loader.

## Features

- Source-aware plans for YouTube, Twitter/X, Threads, Truth Social, Reddit, Instagram Reels, PTT, GitHub, Google Docs, pi.dev sessions, BBC, CNN, LTN, New York Times, ruleset-based Wallhop article routing, PDFs, OpenAI pages, and generic web pages
- Local AnyDoc conversion of public Office, OpenDocument, RTF, EPUB, and CSV document URLs in killable child processes
- Ordered fallback attempts with structured status, timing, and error details
- Browser TLS/HTTP fingerprinting through [`impers`](https://github.com/lexiforest/impers)
- Reusable fetch, `impers`, and Playwright resources with concurrency limits and total deadlines
- ESM library API, TypeScript declarations, and a `sumire-url-reader` CLI

## Installation

```bash
npm install @narumitw/sumire-url-reader
```

## Workspace usage

From this repository root:

```bash
npm install
npm run build --workspace @narumitw/sumire-url-reader
npm test --workspace @narumitw/sumire-url-reader
npm exec --workspace @narumitw/sumire-url-reader -- sumire-url-reader --list
```

## Library API

```ts
import { explainPlan, loadUrl, loadUrlDetailed } from "@narumitw/sumire-url-reader";

const plan = explainPlan("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
console.log(plan.execution_plan);

const text = await loadUrl("https://example.com", { deadlineSeconds: 30 });
console.log(text);

const result = await loadUrlDetailed("https://github.com/user/repo/blob/main/README.md");
console.log(result.loaderId, result.contentType, result.attempts);

const explicit = await loadUrlDetailed("https://example.com/article", {
  loaderNames: ["httpx"],
});
console.log(explicit.loaderId); // httpx
```

URL loading is async-only because JavaScript has no safe synchronous equivalent. `loaderNames` supplies an exact ordered chain: only those loaders are attempted, in order, and failure does not return to automatic planning. Unknown and empty lists are rejected. Prefer automatic planning unless a trusted caller needs a controlled override.

`explainPlan`, `explainLoadChain`, and `planForUrl` remain synchronous and never fetch routing data. They use the current valid Wallhop ruleset snapshot; a cold process shows the original plan until rules are loaded. Their `wallhopRules` option accepts a normalized `WallhopRuleset` snapshot for reproducible planning. A load captures one snapshot after refreshing it and keeps that plan for the operation. `matchPipeline` still identifies the original source pipeline.

The one-shot API accepts `allowedSchemes: new Set(["https"])` to restrict network targets to HTTPS. The same option is available on the `UrlContentClient` constructor. The default permits public HTTP and HTTPS; the option can restrict that set, not permit other protocols. The client copies the set and applies it to initial targets, local fetch redirects, browser requests, curl redirect validation and proxy forwarding, and reported Firecrawl final targets. Firecrawl intermediate redirects and navigation inside third-party transcript/media tools are not independently inspected by this policy.

## Generic HTML extraction

HTTP, curl, and Playwright use the same content selection before Markdown conversion:

- Ignore scripts, styles, and templates when selecting a region.
- Prefer outermost `main` regions. This keeps titles and summaries outside a nested `article`.
- If the selected `main` regions produce no readable Markdown, use outermost `article` regions instead.
- Combine regions of the selected type in document order. Do not select only the first article card or repeat nested regions.
- Exclude regions inside `nav` or `button` elements. Remove `nav` and `button` descendants from selected regions.
- Keep content headers, footers, and asides within selected regions, including article headings, attribution, and qualifications.
- If neither region type produces readable Markdown, retain the existing whole-document conversion.

Readable `noscript` fallbacks and encoded code examples remain supported. HTTP and curl preserve non-HTML text, including Markdown, JSON, and XML, without HTML conversion. Source-specific converters and the exported `htmlToMarkdown` and `extractFirstTagSubtree` helpers keep their existing behavior.

Callers apply their output limits after extraction. The bot's `/f` source loader and `read_url_content` therefore share this selection without increasing their 12,000-character limit. Genuinely oversized selected content is still truncated. Selection does not change URLs, fetch a Markdown alternative, or bypass network safety checks.

## Reusable client

A client must be started before use and closed when finished. It lazily owns one `impers` session and one Playwright browser.

```ts
import { UrlContentClient } from "@narumitw/sumire-url-reader";

await using client = new UrlContentClient({
  deadlineSeconds: 30,
  requestLimit: 8,
  browserLimit: 2,
  workerLimit: 2,
}).start();

const results = await Promise.all([
  client.loadUrl("https://example.com/one"),
  client.loadUrl("https://example.com/two", { loaderNames: ["httpx"] }),
]);
```

A deadline starts before target validation and includes loader construction and waiting for a concurrency slot. Automatic generic attempts use the smaller of their cap and remaining time divided by remaining eligible alternatives: 15 seconds for fast Playwright, 20 seconds for other local methods, and 30 seconds for Firecrawl. Missing requirements are not included in that division. Local attempt timeouts continue the chain; a shared deadline or caller cancellation stops it. Without a shared deadline, the same per-attempt caps still apply. An added automatic Wallhop attempt has a 10-second cap and the same fair-share rule, including before a source-required news loader. Explicit chains and the original source-required fallback attempts retain their existing limits.

Cancellation is propagated through `AbortSignal`; waiting is bounded even if an operation ignores cancellation. Browser navigation is interrupted and its context is closed. The one-shot API allows up to five additional seconds for client cleanup; cleanup continues if that wait expires, and never replaces an original load failure. Reusable clients remain responsible for awaiting `close()`. `getInterruptedAttempts(error, url)` exposes safe attempt records for that URL while preserving the caller's original cancellation reason and identity, including concurrent URLs sharing a signal. Omitting `url` returns the most recently stored records; interruption statuses distinguish `cancelled` from `timeout`.

## Failure diagnostics

`LoaderError.attempts` retains ordered loader outcomes. Each failed attempt can include an additive `diagnostic: FailureDiagnostic` field. `getInterruptedAttempts(error, url)` retains the same fields for cancellation and shared deadlines without changing the original abort reason. Existing `errorCode` values, including `target_http_403`, `firecrawl_api_http_403`, `tls_certificate`, and `transport_failure`, remain compatible.

`FailureDiagnostic` contains only these facts:

- `code: FailureCode`: a stable category from the table below.
- `phase?`: `captions`, `metadata`, `download`, `decode`, `model_load`, `inference`, `transcription`, `loading`, or `validation`.
- `limit?` and `observed?`: finite, nonnegative numeric facts. Duration uses seconds; media size uses bytes.
- `dependency?`: `yt-dlp`, `ffmpeg`, `@huggingface/transformers`, or `onnxruntime-node`, when established by structured invocation or resolution evidence. Legacy `whisper` remains valid for old records.
- `httpStatus?`: the HTTP status, when known. The code distinguishes a service API status from a target status.

| Code | Evidence |
| --- | --- |
| `captions_unavailable` | The caption library did not obtain usable caption tracks; this does not establish an author setting. |
| `caption_language_unavailable` | The caption library reported that the requested language was unavailable. |
| `captions_empty` | Caption extraction returned no non-whitespace text. |
| `caption_extraction_failed` | Caption extraction failed without a more specific established cause. |
| `media_duration_limit` | Valid numeric metadata or decoded samples exceeded the configured duration limit. |
| `media_size_limit` | The downloaded audio file exceeded the configured byte limit. |
| `dependency_missing` | A required executable or package was missing, as reported by structured invocation or resolution evidence. |
| `metadata_failed`, `download_failed`, `transcription_failed` | The corresponding phase failed; no source restriction or limit rejection is implied. |
| `download_timeout`, `transcription_timeout` | The corresponding local budget expired. The download budget includes metadata. |
| `loader_timeout` | A local loader budget expired. `limit` uses seconds; this is not a shared deadline. |
| `target_http_error`, `service_http_error` | A typed HTTP failure from the target website or service API, respectively. |
| `transport_failure`, `tls_certificate` | A structured transport or certificate failure. |
| `deadline_exceeded`, `cancelled` | A shared deadline or caller cancellation, respectively. Neither establishes missing captions or a local transcription timeout. |
| `empty_content`, `configuration_missing`, `unknown` | Empty output, missing configuration, or no established specific cause. |

`FailureDiagnosticError extends LoaderContentError` accepts `(loaderName, url, diagnostic)` and exposes `.diagnostic`. `getFailureDiagnostic(error)` classifies typed facts; use aggregate attempts rather than classifying a `LoaderError` as one cause. `LoaderTimeoutError` and `MissingDependencyError` accept an optional final diagnostic argument and retain their existing class identities.

`attemptRecordToObject` adds `diagnostic` (or `null`) to its existing serialized fields. The nested diagnostic uses the TypeScript field names, including `httpStatus`. Do not use raw exception messages, `LoaderError.details`, or attempt `message` fields as a user-facing or logging contract. Presentation boundaries must allowlist and validate diagnostic fields. Classification does not match upstream messages or command stderr.

## CLI

```bash
sumire-url-reader https://example.com
sumire-url-reader --loader curl-cffi,playwright,httpx https://example.com
sumire-url-reader --list
```

Automatic planning is preferred. Explicit loaders are exact overrides for debugging or allowlisted host integrations; they retain target validation, deadlines, cancellation, resource admission, and requirement checks.

## Pi integration

This package provides the library and `sumire-url-reader` CLI; it does not register Pi tools or bundle Pi skills. Use [`@narumitw/sumire-pi-url-reader`](../pi-url-reader/README.md) for the `read_url_content` tool and both URL-reading skills.

## Name migration

This package was previously `@narumitw/sumire-url-content` in `packages/url-content`. Update imports and workspace paths to `@narumitw/sumire-url-reader` and `packages/url-reader`; replace the `sumire-url-content` CLI command with `sumire-url-reader`. The library API names, including `UrlContentClient`, are unchanged. Pi skill consumers must load `pi-url-reader` instead of this package.

## Runtime requirements

### `impers`

The `curl-cffi` loader uses `impers` with `impersonate: "chrome"`. On first use, `impers` may download its pinned `libcurl-impersonate` build. Set `LIBCURL_PATH` to use an existing library. Standard libcurl works without browser fingerprint impersonation.

### Playwright

Install Chromium for the browser and social loaders:

```bash
npx playwright install chromium
```

### Twitter/X

The Twitter loader first requests the exact status from `api.fxtwitter.com` and verifies the returned status ID. It falls back to Playwright when that API is unavailable. This avoids returning X login or error pages when X blocks browser automation.

### Threads

The `threads` loader recognizes public `threads.com` and `threads.net` post permalinks and `/share/<id>` links. For a share link it requests the mobile page, requires matching Open Graph and canonical post URLs, and applies the existing post metadata extractor. An error page, missing/mismatched post metadata, or a redirect away from the requested Threads share/post fails rather than falling back to generic web scraping. The result contains the author, canonical post URL, and decoded public Open Graph description, which may be only an excerpt of a longer post. Requests and every redirect retain public-target validation, a 20-second timeout, and a 2 MiB response limit.

### Google Docs

The `google-docs` loader converts public document links (`/document/d/<id>`, `/edit`, `/view`, `/preview`, or `/export`, including `/document/u/<account>/d/<id>` variants) to an HTTPS `/export?format=txt` request. It preserves `tab` and `resourcekey` query parameters but drops editor-only parameters and fragments. No Google login, API key, browser, or OAuth token is needed.

Documents must permit unauthenticated viewing and text export. HTTP failures, HTML login/editor pages, non-text responses, and empty exports are rejected rather than passed to generic HTML loaders. Requests and redirects use public-address validation; exports have a 20-second timeout and a 10 MiB response limit. Text is preserved without HTML conversion. Sheets, Slides, and published `/document/d/e/.../pub` links are not handled by this loader.

### New York Times

The `nytimes` loader recognizes dated `.html` article URLs on `nytimes.com` and `www.nytimes.com`, including public share query parameters. Homepages, section pages, live coverage, and other New York Times services retain generic planning.

The loader tries HTTP, browser-fingerprinted HTTP, then Playwright. It extracts Markdown from New York Times article-body elements, removes advertising and navigation elements, and falls back to JSON-LD `articleBody`. A page without article text fails instead of returning a login, challenge, or navigation page through generic fallback. It returns only text present in the public response; that text can be an excerpt. It does not supply subscription access or solve browser challenges. No additional API key or runtime setting is needed.

Requests retain public-target and redirect validation, 20-second HTTP transport timeouts, a browser timeout of up to 30 seconds, and 10 MiB response limits. The client deadline and caller cancellation apply to all attempts.

```bash
sumire-url-reader https://www.nytimes.com/2026/11/06/us/politics/chinese-spy-agency-nvidia-jensen-huang.html
```

Live check on 2026-11-09: this original URL returned article text through the automatic `wallhop` preference, followed by a cached plan of `wallhop`, then `nytimes`. Direct publisher retrieval still returns HTTP 403; the successful result does not establish direct New York Times access. Use `--loader nytimes` or `loaderNames: ["nytimes"]` to require the original loader without automatic Wallhop routing.

### Wallhop

Automatic article and generic-web loads consult the published [Wallhop ruleset](https://wallhop.io/ruleset). A matching URL tries `wallhop` first. Failure returns to the original loader chain, in its original order and with the original URL and content contract. Unmatched URLs retain their original content loaders. PDF, document, code, social, and session plans are not changed.

Matching uses `domain` and `domains`, with exact hostnames or dot-separated subdomains, plus optional literal `paths` prefixes. Hostnames are normalized for case, IDNA, and a trailing dot. A `www.example.com` entry does not include `example.com`. Query parameters and fragments do not affect matching. Only these routing fields are retained; upstream cookies, headers, JavaScript, regular expressions, and URL modification rules are not used locally.

The process shares one in-memory ruleset cache. Valid snapshots last one hour; failed refreshes back off for one minute. The fixed HTTPS metadata request rejects redirects, has a 2-second timeout, and enforces a streamed 256 KiB limit plus parser size/count limits. Each load waits at most 2 seconds or one quarter of its remaining deadline, whichever is smaller. Missing, expired, or invalid rules leave the original plan available. Concurrent callers share refresh work; cancelling one waiter does not cancel another waiter. The separate metadata request does not occupy a content-loader request slot.

Original targets are validated before metadata preparation. Explicit loader lists, explicit Wallhop links, non-article source plans, IP-address targets, and HTTP-only clients do not fetch this metadata. The catalog request does not contain the article URL. **Matching article URLs, including their query strings, are automatically sent to Wallhop.** Use an explicit original loader when the URL must not be sent to this third-party service. Trusted hosts can inject a `WallhopRulesetProvider` through the client constructor’s `wallhopRuleset` option for controlled snapshots and isolated testing.

An explicit Wallhop prefix remains available:

```bash
sumire-url-reader https://wallhop.io/https://www.nytimes.com/2026/11/06/us/politics/chinese-spy-agency-nvidia-jensen-huang.html
```

The `wallhop` loader accepts prefix, `/raw/`, and `/api/` links on `wallhop.io` and normalizes them to HTTPS `/raw/<target-url>`. It preserves the embedded target query and drops the fragment. Automatic planning wraps only ruleset matches; it does not make Wallhop a fallback for unrelated websites. Explicit links also send the embedded URL, including its query, to Wallhop. No API key, browser, or new runtime setting is needed.

The loader parses the embedded URL before normalizing the wrapper path, including redirect locations and source metadata. Dot segments remain within the original article host. It validates the embedded target as public HTTP(S) before any service request. It rejects credentials and recursive Wallhop targets, applies the client scheme policy to both URLs, and checks every local redirect, including new embedded targets. It rejects article-target changes on Wallhop redirects. Wallhop performs remote navigation and archive lookups; their intermediate targets cannot be independently inspected by this package.

Responses must be HTML with article prose or JSON-LD `articleBody`. Available source links and canonical metadata must match the requested article host and path; nonempty source queries must also match. Reader controls and non-content elements are removed before Markdown conversion. Recognized challenge DOM elements and challenge headings in article prose, rendered output, or JSON-LD are rejected. Empty readers fail. Explicit Wallhop links do not gain generic fallback; an automatic preference failure continues through the original chain. The loader has a 30-second total timeout and a streamed 10 MiB response limit. Caller cancellation and the client deadline apply throughout validation, requests, and body reading.

HTTP failures from Wallhop use `service_http_error` diagnostics. Failures after a redirect to another public host retain `target_http_error`. A Wallhop HTTP status does not independently establish the original publisher's status.

The request preserves encoded target query text, but identical upstream forwarding, service availability, final publisher URLs, and article completeness are not guaranteed. For an operational smoke check when Wallhop is available, run the original NYTimes URL above to test ruleset preparation and automatic preference, or the prefixed-URL CLI example to test explicit loading, and verify that it returns article prose rather than reader controls or a challenge. This check does not establish subscription access or complete extraction.

### Firecrawl

Set `FIRECRAWL_API_KEY` for OpenAI web pages or explicit `firecrawl` loading:

```bash
export FIRECRAWL_API_KEY=...
```

The loader calls Firecrawl's `POST /v2/scrape` and reads `data.markdown`. It sends `maxAge: 0` to request a fresh scrape instead of using v2's default cached results. An HTTP error is reported as an error from the Firecrawl API, not from the target website. Responses are streamed with a 10 MiB cap, empty/challenge results are rejected, and reported final URLs are validated as public targets under the client's scheme policy. Firecrawl performs remote navigation; intermediate redirects inside that service cannot be independently inspected by this package.

Hosts can pass `firecrawlApiKey?: string | null` to `loadUrl`, `loadUrlDetailed`, the `UrlContentClient` constructor, and each client load. A per-load value overrides the constructor value. Omitted or `undefined` uses the standalone `FIRECRAWL_API_KEY` environment setting; explicit `null` disables environment fallback, including requirement checks and loader eligibility. An empty string also means unavailable. Each load captures its credential before asynchronous work, so concurrent loads can use different keys without changing the environment. `explainPlan`, `explainLoadChain`, `resolveLoadChain`, and `resolveExplicitLoadChain` accept the same option. `createLoader` and `getLoaderFactory` accept it in their third argument; direct `FirecrawlLoader` construction uses `apiKey?: string | null`.

Firecrawl removes exact echoes of the operation's credential from returned Markdown and uses fixed public errors without upstream bodies or exception causes. The operation retains its redactor during key replacement or deletion. Exact-value redaction does not remove transformed or encoded values and is not an isolation boundary.

For ordinary HTML pages, opt in with `loadUrlDetailed(url, { firecrawlFallback: true })` or `client.loadUrlDetailed(url, { firecrawlFallback: true })`. This adds Firecrawl after all local generic alternatives. The default is `false`, even when an API key exists: opting in sends the target URL (including its query) to an external service and may incur charges. Missing keys skip this alternative; less than one second of remaining time also skips it. Explicit Firecrawl selection and the existing OpenAI web pipeline are unchanged. Source-required document and social pipelines never gain generic fallback.

### AnyDoc

The `anydoc` worker loader uses [`@firecrawl/anydoc`](https://github.com/firecrawl/anydoc) locally to convert public document URLs to Markdown. Automatic matching uses the decoded URL filename, ignoring query parameters and fragments:

- Word: `.doc`, `.docx`, `.docm`
- PowerPoint: `.ppt`, `.pps`, `.pot`, `.pptx`, `.pptm`, `.ppsx`, `.ppsm`
- Excel: `.xls`, `.xlsx`, `.xlsm`, `.xlsb`
- OpenDocument: `.odt`, `.ods`, `.odp`
- Other: `.rtf`, `.epub`, `.csv`

Existing source-specific plans, including Google Docs, GitHub, and PDF, retain precedence. PDF URLs can also be converted explicitly with `sumire-url-reader --loader anydoc https://example.com/report.pdf`. Extensionless download endpoints and local Office-file paths are not matched.

Keep npm optional dependencies enabled so the AnyDoc native binding for your platform is installed. Conversion does not require `FIRECRAWL_API_KEY` and always uses `ocr: "reject"`: scanned PDFs requiring OCR fail with `needsOcr`, and documents are never sent to hosted OCR. Format detection uses the bytes first, then the filename for formats such as CSV.

Downloads and redirects use public-address validation. The loader rejects HTML/login pages, HTTP errors, and empty documents; it caps downloads at 20,000,000 bytes, download plus conversion at 30 seconds, and Markdown at 1,000,000 characters plus an explicit truncation marker. Within a reusable `UrlContentClient`, worker admission covers the download and conversion together. Cancellation or timeout kills the isolated child; conversion capacity is retained until the child closes. The shared child runner is exported from `@narumitw/sumire-url-reader/anydoc` and is also used for Telegram attachments.

### PDF

Automatic PDF parsing still uses `pdf-parse`. Remote targets must return `application/pdf`; local `.pdf` paths are also supported. Explicit `anydoc` loading supports remote PDF URLs only.

### yt-dlp and Transformers.js audio

YouTube captions use `youtube-transcript` first. Audio fallback uses
`@huggingface/transformers` 4.3.2 and native `onnxruntime-node` on CPU, not the
Python Whisper CLI or a hosted audio API. Keep npm optional dependencies enabled
for native ONNX and `sharp` binaries. The production target is Linux x86_64 with
glibc and Node.js 26. Local use also needs FFmpeg and Python with
`yt-dlp[default,deno]==2026.8.19`; the extras provide EJS scripts and Deno for
YouTube challenges. PyTorch and `openai-whisper` are not required.

The default model is multilingual `Xenova/whisper-tiny`, revision
`5332fcc35e32a33b86612b9a57a89be7906102b1`, CPU `q8`, with two inference threads.
The first transcription downloads model files. The cache is under
`XDG_CACHE_HOME/transformers` (`/app/.cache/transformers` in the container),
persisted by Compose's `transformers-cache`. Imports and caption-only loads do
not fetch weights. Python Whisper weights in the retained `whisper-cache` cannot
be reused. Transformers.js 4.3.2 otherwise defaults to English; the backend
selects the language token from model logits and uses `task: "transcribe"`,
not warning-text parsing or forced English. Long audio uses 30-second chunks
with a 5-second stride; this is not resumable or disk-streamed inference.

One process-local admission slot is shared with Telegram audio through
`@narumitw/sumire-url-reader/audio`. Admission precedes download. FFmpeg decodes
local input to bounded mono 16 kHz float32 PCM. A persistent, lazily started
Node.js child owns native inference and reuses only the selected model. Timeout
or cancellation stops decode and kills active inference, then waits for process
closure before removing temporary files and releasing capacity. Hosts must
close audio resources on shutdown with `closeAudioTranscriber`; the `./audio`
export also provides `withAudioTranscriber` for shared admission. Its callback
receives `(transcribe, signal)`; pass that signal to preparation and download I/O
so shutdown can stop them before inference. Standalone CLI processes have
separate slots and clean up their own resources.

`YtdlpLoader` no longer accepts `whisperPath`; remove CLI-path configuration.
`commandRunner` remains for yt-dlp. `model: "tiny"` remains an alias for the
default model; use a full Hugging Face Hub model ID for another model. The pinned
default revision does not apply to other IDs. English-only Whisper overrides
skip language detection and multilingual generation options when the model's
`is_multilingual` field is false. Tests must inject ASR fixtures instead of a
fake Whisper executable.

YouTube and Reel downloads use canonical video URLs without arbitrary query
parameters or user-level yt-dlp configuration. Metadata and download share a
300-second budget. Valid finite metadata above 3,600 seconds rejects before
download; missing or invalid metadata does not establish a duration rejection.
Decoded samples also enforce the duration limit without silent truncation. The
100 MiB download limit and actual downloaded-file check remain. Malformed
metadata reports `metadata_failed`; an absent filtered audio file reports
`download_failed`, not a proven size or duration rejection.

Decode, model loading, and inference share the maximum 3,000-second transcription
budget; phase changes do not restart it. The bot's 3,600-second total URL deadline
includes admission and can expire sooner. Its 12,000-character output limit and
explicit truncation marker are unchanged. Text-command stdout/stderr remains
bounded to 1 MiB; PCM uses a separate bounded channel. Missing executables require
structured invocation evidence; upstream stderr does not prove a missing FFmpeg
or source restriction. Third-party media redirects still cannot be independently
inspected. These limits do not guarantee completion of a long video. No durable
long-job system, SRT/VTT delivery, or performance improvement is provided.

## Extraction policy

Strict source plans do not accept unrelated generic HTML:

- YouTube video URLs require transcript output.
- Twitter status, Threads post/share, Reddit, Truth Social, PTT, Reel, PDF, pi.dev session, GitHub, and Google Docs plans require their matching source loader.
- BBC, CNN, and LTN use article-aware extraction after HTTP, `impers`, or browser retrieval. New York Times uses its article-body selectors; explicit Wallhop links use its raw endpoint.
- Generic pages try `curl-cffi` (`impers`), fast Playwright (`domcontentloaded`), standard fetch, then Playwright network-idle; opted-in Firecrawl is last. Successful extraction stops further attempts.
- AnyDoc document plans require native document conversion and do not fall back to generic HTML.
- Generic HTML and XHTML conversion removes `script`, `style`, and `template` nodes before Markdown extraction, but keeps readable no-JavaScript content inside `noscript`. Non-HTML textual responses retain literal tags instead of being parsed as HTML; escaped markup in visible HTML code examples is preserved. Empty output and recognized challenge headings are rejected so the chain can continue.

## Kabigon compatibility

All 20 loader IDs from Kabigon `0.19.6` remain registered. This is name and contract compatibility, not byte-for-byte behavioral identity. Sumire keeps stricter source verification, public-target and redirect checks, bounded responses and media, cancellation cleanup, and Node.js-specific transport/transcription implementations. The versioned [Kabigon loader parity matrix](../../docs/kabigon-loader-parity.md) records applicability, pipeline placement, resource admission, limits, outputs, failures, and intentional differences for every baseline loader. Sumire-only loaders are documented separately as `anydoc`, `threads`, `google-docs`, `nytimes`, and `wallhop`.

## Implementation notes

- Names use TypeScript camelCase (`loadUrl`, `explainPlan`, `loaderId`). `toObject()` helpers expose snake_case diagnostic objects.
- HTML-to-Markdown conversion uses Turndown, so whitespace and Markdown punctuation may differ while preserving extracted content.
- Browser-like HTTP requests use `impers`.
- Audio transcription runs native Transformers.js inference in a shared, killable Node.js child, outside the caller's event loop.
- YouTube language preference is attempted in order through `youtube-transcript`.

## Development

```bash
npm run format:check --workspace @narumitw/sumire-url-reader
npm run lint --workspace @narumitw/sumire-url-reader
npm run typecheck --workspace @narumitw/sumire-url-reader
npm test --workspace @narumitw/sumire-url-reader
npm run build --workspace @narumitw/sumire-url-reader
```
