import { type Context, withAbortSignal } from "@earendil-works/chord/context"
import type { ShellExecOptions } from "@earendil-works/pi-durable/env"
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node"
import type { ShellPolicy } from "../admin/shell.js"
import type { RestrictedFiles } from "./restricted-files.js"

/** Use Pi's host shell without inheriting the bot process environment. */
export class HostBashEnv extends NodeExecutionEnv {
  constructor(
    cwd: string,
    private readonly policy: ShellPolicy,
  ) {
    super({ cwd })
  }

  override async exec(
    command: string | readonly string[],
    options: ShellExecOptions | undefined,
    context: Context,
  ) {
    const validate = this.policy.authorizeShell()
    const environment = await this.policy.shellEnvironment(context.abortSignal)
    context.abortSignal?.throwIfAborted()
    validate(environment)
    const fields = Object.fromEntries(
      Object.entries(environment).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    )
    // NodeExecutionEnv copies these fields at spawn, after asynchronous shell and cwd checks.
    const env = new Proxy(fields, {
      ownKeys(target) {
        context.abortSignal?.throwIfAborted()
        validate(target)
        return Reflect.ownKeys(target)
      },
    })
    return super.exec(command, { ...options, inheritEnv: false, env }, context)
  }
}

/** Pi bash and Telegram /bash share the chat's workspace lease, not its virtual filesystem. */
export function withHostBash<T>(
  workspace: RestrictedFiles,
  policy: ShellPolicy,
  context: Context,
  run: (env: HostBashEnv, scoped: Context) => Promise<T>,
) {
  return workspace.runExclusive("bash", context.abortSignal, async (signal) => {
    const host = new HostBashEnv(workspace.spec.workspace.root, policy)
    try {
      return await run(host, withAbortSignal(signal, context))
    } finally {
      await host.cleanup(context)
    }
  })
}
