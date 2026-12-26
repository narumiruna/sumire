import { setImmediate } from "node:timers/promises"
import { Tokenizer } from "htmlparser2"

// Scan through the first head tag or stop at the first content if the head is implicit.
// Token offsets must be byte offsets: Latin-1 preserves every byte and HTML delimiters are ASCII.
export async function metadataOffset(bytes: Buffer, signal: AbortSignal) {
  const bom = bytes.toString("utf8", 0, 3) === "\uFEFF" ? 3 : 0
  let offset = bom
  let tag = ""
  const finishTag = (end: number) => {
    if (tag === "html" || tag === "head") offset = end + 1
    if (tag !== "html") tokenizer.pause()
  }
  const tokenizer = new Tokenizer(
    { decodeEntities: false },
    {
      ondeclaration(_start, end) {
        offset = end + 1
      },
      onopentagname(start, end) {
        tag = end - start === 4 ? bytes.toString("latin1", start, end).toLowerCase() : ""
      },
      onopentagend: finishTag,
      onselfclosingtag: finishTag,
      ontext(start, end) {
        if (/[^\t\n\f\r ]/u.test(bytes.toString("latin1", Math.max(bom, start), end)))
          tokenizer.pause()
      },
      onclosetag() {
        tokenizer.pause()
      },
      oncomment() {},
      onprocessinginstruction() {},
      oncdata() {},
      onattribdata() {},
      onattribentity() {},
      onattribend() {},
      onattribname() {},
      ontextentity() {},
      onend() {},
    },
  )

  // Long comments and attributes must not retain a DOM or block the bot event loop.
  const chunk = 64 * 1024
  for (let start = 0; tokenizer.running && start < bytes.length; start += chunk) {
    if (start) await setImmediate(undefined, { signal })
    tokenizer.write(bytes.toString("latin1", start, start + chunk))
  }
  return offset
}
