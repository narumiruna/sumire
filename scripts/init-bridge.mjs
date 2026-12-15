import { randomBytes } from "node:crypto"
import { linkSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// The private volume is writable only for this networkless, short-lived process.
// The two read-only consumers run as different unprivileged UIDs.
export function initialize(directory) {
  const token = join(directory, "token")
  if (!lstatSync(token, { throwIfNoEntry: false })) {
    const temporary = join(directory, randomBytes(16).toString("hex"))
    writeFileSync(temporary, randomBytes(32).toString("hex"), {
      flag: "wx",
      mode: 0o444,
      flush: true,
    })
    try {
      linkSync(temporary, token)
    } finally {
      unlinkSync(temporary)
    }
  }
  if (!lstatSync(token).isFile() || !/^[a-f0-9]{64}$/.test(readFileSync(token, "utf8"))) {
    throw new Error("Invalid bridge credential; restore the matching backup")
  }
}

if (import.meta.main) initialize("/run/bridge")
