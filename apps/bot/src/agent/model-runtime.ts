import path from "node:path"

import { ModelRuntime } from "@earendil-works/pi-coding-agent"

export async function createBotModelRuntime(agentDir: string, suppliedModelRuntime?: ModelRuntime) {
  const modelRuntime =
    suppliedModelRuntime ??
    (await ModelRuntime.create({
      authPath: path.join(agentDir, "auth.json"),
      modelsPath: null,
      modelsStorePath: path.join(agentDir, "models-store.json"),
      refreshOnCreate: false,
    }))
  return { modelRuntime }
}
