# Sumire Image Generation

Private Node.js 26 ESM client for generating or editing one image through Codex.

**Experimental:** These internal ChatGPT endpoints are not the public OpenAI Images API. They can change or reject third-party clients. Offline tests do not prove account entitlement or live compatibility.

## Contract

- Generation: `POST https://chatgpt.com/backend-api/codex/images/generations` without `images`.
- Editing: `POST https://chatgpt.com/backend-api/codex/images/edits` with an ordered `images` array of `{"image_url":"data:image/png;base64,…"}` objects. The client derives each MIME type from the validated bytes.
- Request: `prompt`, `model: "gpt-image-2"`, `quality: "auto"`, `size: "auto"`, and `background: "opaque"`. Omit `n`.
- Response: exactly one `data[].b64_json` image. URLs, file references, and assistant text are not image bytes.
- Authentication: compatible Pi `openai-codex` OAuth, resolved by the host through public `ModelRuntime` APIs. Pi owns token storage and refresh.
- Headers: Bearer token, `ChatGPT-Account-ID`, JSON content type, and an honest `sumire-imagegen` originator/User-Agent. Other provider headers are not forwarded. No Codex turn or session identity is invented.
- The account header comes from the token's `https://api.openai.com/auth.chatgpt_account_id` claim. This parses a claim, not a JWT signature verification.
- The separate Pi `openai` OAuth flow, API keys, custom gateways, and credentials held only by Codex CLI are not substitutes. No credential files are imported.

Protocol evidence: OpenAI Codex commit `d4bdafd378a8e328a67a4cd3557b5fe634af378c`, `codex-rs/codex-api/src/{images.rs,endpoint/images.rs}` and `codex-rs/ext/image-generation/src/{tool,backend}.rs`. The edit contract follows [`@narumitw/pi-codex-imagegen` 0.3.0](https://github.com/narumiruna/pi-extensions/pull/2336).

## API

```typescript
import { generateImage } from "@narumitw/sumire-imagegen"

const image = await generateImage(
  { prompt: "A small watercolor fox" },
  { resolveAuth, signal },
)
// image.bytes, mimeType, extension, width, height, requestId?

const edited = await generateImage(
  { prompt: "Change the background to a beach", images: [image.bytes.toString("base64")] },
  { resolveAuth, signal, uploadsAllowed },
)
```

The host supplies `resolveAuth(signal)`, which resolves to `{ accessToken }`, and an optional caller `signal`. The `fetch` dependency is injectable for deterministic tests. The package does not write files, send Telegram messages, select chat models, start an agent, or store credentials.

For edits, supply 1–5 canonical Base64 strings, not data URLs, filenames or MIME types. The client validates each static PNG, JPEG or WebP with the output decoder and limits the combined decoded input to 32 MiB. An empty or invalid selection fails before authentication. The host's synchronous `uploadsAllowed()` must return `true` after authentication, immediately before dispatch. The client never drops references or falls back to generation.

Treat prompts and image data as untrusted. Both operations can consume account quota even after local cancellation or timeout. Usage is not reported as an invented Pi dollar cost.

## Limits and errors

See the [request client](src/index.ts) for input limits, deadlines, and safe error kinds, and the [decoder](src/image.ts) for supported formats and raster limits. Headers can take the remaining total budget because generation may precede them. JPEG and WebP checks are not full entropy decoding or a codec-security guarantee. Per-image bounds are not a total process memory limit.

## Bot integration

The bot owns reference selection, auth/policy checks, private artifact files, durable receipts, and Telegram transport. `generate_image` and `edit_image` require compatible Codex OAuth and separate approval in **Tool permissions**. Each permission applies to all approved, unpaused chats. A tool receipt does not itself send an image.

## Verification and recovery

Run from the repository root:

```bash
npm test --workspace @narumitw/sumire-imagegen
npm run typecheck --workspace @narumitw/sumire-imagegen
npm run build --workspace @narumitw/sumire-imagegen
```

Tests use synthetic OAuth tokens and image responses. Live account access remains unverified until a separately authorized request succeeds. Do not publish this private package, create release tags, or use publication as a smoke test.

Disable `generate_image` and `edit_image` in **Tool permissions** to stop both operations. See [bot image generation](../../apps/bot/README.md#image-generation) for pending media recovery and deployment constraints.

## License

MIT. Static image validation and fixture portions are adapted from `@narumitw/pi-codex-imagegen`; its copyright notice is retained in [LICENSE](LICENSE).
