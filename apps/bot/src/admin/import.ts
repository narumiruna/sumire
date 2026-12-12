import type { ModelRuntime } from "@earendil-works/pi-coding-agent"
import type { AdminStore } from "./store.js"

/** The pre-v6 models import already initialized providers. Never read model choices from sessions. */
export function importProviders(store: AdminStore, runtime: ModelRuntime) {
  if (store.db.prepare("SELECT name FROM imports WHERE name IN ('models','providers')").get())
    return
  const { policy, revision } = store.snapshot()
  const providers = policy.providers.length
    ? []
    : runtime
        .getProviders()
        .filter((provider) => runtime.hasConfiguredAuth(provider.id))
        .slice(0, 64)
        .map(({ id }) => ({ id, enabled: true, models: [] }))
  const record = () => {
    store.db
      .prepare("INSERT INTO imports VALUES ('providers',?)")
      .run(JSON.stringify({ providers: providers.length }))
  }
  if (providers.length === 0) return record()
  store.save({ ...policy, providers }, revision, "system", "providers.import", "providers", record)
}
