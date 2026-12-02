const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u

export function validateThreeProjectBaseDomain(input: string, adminHostname?: string): string {
  const domain = input.toLowerCase()
  const labels = domain.split(".")
  if (
    domain.length > 220 ||
    labels.length < 2 ||
    !labels.every((label) => dnsLabel.test(label)) ||
    !/[a-z]/u.test(labels.at(-1) ?? "")
  )
    throw new Error("THREE_PROJECTS_BASE_DOMAIN must be a DNS name without a wildcard or scheme")
  // Conservatively reject a shared final two-label suffix, even under a multi-label registry.
  if (adminHostname && labels.slice(-2).join(".") === siteSuffix(adminHostname))
    throw new Error(
      "THREE_PROJECTS_BASE_DOMAIN must not share the administration site's DNS suffix",
    )
  return domain
}

function siteSuffix(host: string): string {
  return host.toLowerCase().replace(/\.$/u, "").split(".").slice(-2).join(".")
}
