import type { RuntimeConfigReader } from "@narumitw/sumire-runtime-config"
import type { GitHubAuth } from "./github-auth.js"
import type { AdminStore } from "./store.js"

export interface ShellPolicy {
  shellEnvironment(signal?: AbortSignal): Promise<NodeJS.ProcessEnv>
  authorizeShell(): (environment: NodeJS.ProcessEnv) => void
}

export interface ShellControl {
  store: AdminStore
  github?: GitHubAuth
  runtime?: RuntimeConfigReader
}

export function createShellPolicy(
  { store, github, runtime }: ShellControl,
  authorize: (name: string) => void,
): ShellPolicy {
  return {
    async shellEnvironment(signal) {
      await github?.resolveToken(signal)
      return adminShellEnvironment(process.env, runtime)
    },
    authorizeShell() {
      authorize("bash")
      const epoch = store.snapshot().epoch
      return (environment) => {
        authorize("bash")
        if (store.snapshot().epoch !== epoch)
          throw new Error("Settings changed before shell dispatch")
        if (environment.GH_TOKEN !== runtime?.readSecret("GH_TOKEN"))
          throw new Error("GitHub credentials changed before shell dispatch")
      }
    },
  }
}

// Preserve runtime paths, Otter, and the applied GitHub CLI credential only.
// This prevents direct environment inheritance. It does not isolate same-user files or processes.
const shellFields = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "TERM",
  "XDG_CACHE_HOME",
  "PLAYWRIGHT_BROWSERS_PATH",
  "LIBCURL_PATH",
  "IMPER_DOWNLOAD_LIBCURL",
  "OTTER_TOKEN",
] as const
export function adminShellEnvironment(
  environment: NodeJS.ProcessEnv,
  runtime?: RuntimeConfigReader,
): NodeJS.ProcessEnv {
  const token = runtime?.readSecret("GH_TOKEN")
  if (token?.includes("\0"))
    throw new Error("Stored GH_TOKEN is invalid; replace it in Secrets & variables.")
  return {
    ...Object.fromEntries(
      shellFields.flatMap((key) =>
        environment[key] === undefined ? [] : [[key, environment[key]]],
      ),
    ),
    GH_PROMPT_DISABLED: "1",
    ...(token ? { GH_TOKEN: token } : {}),
  }
}
