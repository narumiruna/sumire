import { effectivePolicy } from "@narumitw/sumire-policy"
import type { Inventory, Policy } from "./api.js"

export function providerSelection(policy: Policy) {
  const ref = policy.model
  const split = ref?.indexOf("/") ?? -1
  return ref && split > 0
    ? { provider: ref.slice(0, split), model: ref.slice(split + 1) }
    : { provider: "", model: "" }
}

/** Allow one model without selecting it or granting its provider's full catalog. */
export function withProviderModel(policy: Policy, ref: string): Policy {
  return { ...policy, models: [...new Set([...policy.models, ref])] }
}

/** Only an explicit removal clears the selection. Adding a model never selects it. */
export function withModelAvailability(policy: Policy, models: string[]): Policy {
  if (policy.model && policy.models.includes(policy.model) && !models.includes(policy.model))
    return { ...policy, models, model: null, thinking: "off" }
  return { ...policy, models }
}

/** Compare the actual draft: restoring a removed model does not restore its selection. */
export function modelRemovalImpact(before: Policy, after: Policy) {
  const saved = effectivePolicy(before)
  const draft = effectivePolicy(after)
  const removed = saved.models.filter((ref) => !draft.models.includes(ref))
  if (!removed.length && saved.model === draft.model && saved.thinking === draft.thinking)
    return null
  return { saved, draft, removed }
}

export function providerReferences(policy: Policy, provider: string) {
  const prefix = `${provider}/`
  return {
    allowed: policy.models.filter((ref) => ref.startsWith(prefix)),
    model: policy.model?.startsWith(prefix) ? policy.model : null,
  }
}

/** Only configured or policy-referenced providers belong in the main list. */
export function configuredProviders(policy: Policy, inventory: Inventory, saved?: Policy) {
  const ids = new Set<string>()
  for (const provider of inventory.providers) if (provider.configured) ids.add(provider.id)
  // Keep saved providers reachable while a draft removes their last reference.
  for (const source of saved ? [saved, policy] : [policy]) {
    for (const provider of source.providers) ids.add(provider.id)
    for (const ref of [...source.models, source.model]) {
      if (ref?.includes("/")) ids.add(ref.slice(0, ref.indexOf("/")))
    }
  }
  return [...ids].sort().map((id) => ({
    id,
    name: inventory.providers.find((provider) => provider.id === id)?.name ?? id,
    configured: inventory.providers.find((provider) => provider.id === id)?.configured ?? null,
    references: providerReferences(policy, id),
  }))
}

/** Exclude the entire managed list from setup results, even when a status filter hides a row. */
export function searchProviders<T extends { id: string; name: string }>(
  providers: T[],
  query: string,
  exclude: { id: string }[] = [],
) {
  const search = query.trim().toLowerCase()
  const seen = new Set(exclude.map((provider) => provider.id))
  return providers.filter(({ id, name }) => {
    if (seen.has(id) || !`${name} ${id}`.toLowerCase().includes(search)) return false
    seen.add(id)
    return true
  })
}

/** Provider login URLs are untrusted data. Never render executable URL schemes. */
export function loginUrl(value?: string): string | undefined {
  if (!value) return
  try {
    const url = new URL(value)
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password)
      return url.href
  } catch {
    return
  }
}
