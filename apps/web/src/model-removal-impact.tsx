import type { Policy } from "./api.js"
import { t } from "./i18n.js"
import { thinkingLabel } from "./model-settings.js"
import { modelRemovalImpact } from "./provider-policy.js"
import { Prose } from "./surfaces.js"

/** Review the staged policy, not the catalog or the currently visible chat directory. */
export function ModelRemovalImpact({ before, after }: { before: Policy; after: Policy }) {
  const impact = modelRemovalImpact(before, after)
  if (!impact) return null
  const { saved, draft, removed } = impact
  return (
    <section
      aria-label={t("model.removalImpact")}
      className="provider-impact-row"
      aria-live="polite"
    >
      <strong>{t("model.configurationImpact")}</strong>
      {removed.length > 0 && (
        <Prose>{t("model.removedAvailability", { models: removed.join(", ") })}</Prose>
      )}
      <Prose>
        {t("model.allowedTransition", {
          before: saved.models.join(", ") || t("model.emptyList"),
          after: draft.models.join(", ") || t("model.emptyList"),
        })}
      </Prose>
      <Prose>
        {t("model.effectiveTransition", {
          before: saved.model ?? t("model.notConfigured"),
          after: draft.model ?? t("model.notConfigured"),
        })}{" "}
        {t("model.thinkingTransition", {
          before: thinkingLabel(saved.thinking),
          after: thinkingLabel(draft.thinking),
        })}
      </Prose>
      {saved.model && !draft.model && <Prose>{t("model.restorationHelp")}</Prose>}
      <Prose>{t("model.githubImpact")}</Prose>
    </section>
  )
}
