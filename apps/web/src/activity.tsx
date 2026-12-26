import type { AuditEntry, ImportReport } from "@narumitw/sumire-contracts"
import { Badge, Code, Flex, Heading, Text } from "@radix-ui/themes"
import { getLocale, t } from "./i18n.js"
import { countText } from "./status-text.js"
import { Disclosure, Panel, Prose, StatusLabel } from "./surfaces.js"

export type { AuditEntry, ImportReport } from "@narumitw/sumire-contracts"

function failedImports(report: ImportReport["report"]) {
  return Array.isArray(report.failedChatIds) ? report.failedChatIds.length : 0
}

export function ImportHistory({ reports }: { reports: ImportReport[] }) {
  if (!reports.length)
    return (
      <Text as="p" size="2" color="gray" className="empty-state">
        {t("audit.noImportHistory")}
      </Text>
    )
  return (
    <Flex direction="column" gap="3" className="import-history settings-stack">
      <Prose size="2" color="gray" className="section-copy">
        {t("audit.importScope")}
      </Prose>
      {[...reports]
        .sort(
          (a, b) =>
            failedImports(b.report) - failedImports(a.report) ||
            Number(b.report.reviewRequired === true) - Number(a.report.reviewRequired === true),
        )
        .map(({ name, report }) => (
          <Panel key={name} className="import-report">
            <Flex direction="column" gap="3">
              <Flex align="center" gap="2" wrap="wrap" className="section-heading">
                <Heading as="h4" size="2">
                  {name}
                </Heading>
                {failedImports(report) > 0 && (
                  <Badge color="red">{t("audit.importFailures")}</Badge>
                )}
                {((typeof report.skippedServers === "number" && report.skippedServers > 0) ||
                  (typeof report.unscannedEntries === "number" && report.unscannedEntries > 0)) && (
                  <Badge color="orange">{t("audit.incompleteImport")}</Badge>
                )}
                {report.reviewRequired === true && (
                  <Badge color="orange">{t("audit.reviewAtImport")}</Badge>
                )}
              </Flex>
              <Text as="p" size="2" className="import-report-summary">
                {typeof report.servers === "number" &&
                  t("audit.importedCount", { count: countText(report.servers, "server") })}
                {typeof report.providers === "number" &&
                  t("audit.importedCount", { count: countText(report.providers, "provider") })}
                {typeof report.imported === "number" &&
                  t("audit.importedCount", { count: countText(report.imported, "model setting") })}
                {Array.isArray(report.failedChatIds) &&
                  t("audit.failedCount", { count: countText(report.failedChatIds.length, "chat") })}
                {typeof report.skippedServers === "number" &&
                  t("audit.skippedCount", { count: countText(report.skippedServers, "server") })}
                {typeof report.unscannedEntries === "number" &&
                  t("audit.unscannedCount", {
                    count: countText(report.unscannedEntries, "entry"),
                  })}
                {Array.isArray(report.decisions) &&
                  t("audit.decisionCount", {
                    count: countText(report.decisions.length, "recorded access decision"),
                  })}
              </Text>
              <details>
                <summary>{t("audit.importDetails")}</summary>
                <pre>{JSON.stringify(report, null, 2)}</pre>
              </details>
            </Flex>
          </Panel>
        ))}
    </Flex>
  )
}

export const operationNames = (): Record<string, string> => ({
  "tools.register": t("audit.toolsRegistered"),
  "skills.register": t("audit.skillsRegistered"),
  "settings.update": t("audit.settingsSaved"),
  "settings.apply": t("audit.settingsApplication"),
  "settings.shared-policy": t("audit.sharedPolicy"),
  "chat.model.update": t("audit.chatModelChanged"),
  "chat.access.approve": t("audit.chatAccessApproved"),
  "telegram.transport.change": t("audit.telegramModeChange"),
  "admin.login": t("audit.adminSignedIn"),
  "admin.logout": t("audit.adminSignedOut"),
  "admin.passkey.register": t("audit.passkeyRegistered"),
  "mcp.import": t("audit.mcpImported"),
  "mcp.update": t("audit.mcpSaved"),
  "mcp.delete": t("audit.mcpDeleted"),
  "models.import": t("audit.modelsImported"),
  "providers.import": t("audit.providersImported"),
  "provider.credential": t("audit.credentialChanged"),
  "provider.oauth.complete": t("audit.signInCompleted"),
})

export const outcomeNames = (): Record<string, string> => ({
  saved: t("audit.saved"),
  migrated: t("audit.migrated"),
  applied: t("audit.applied"),
  failed: t("record.failed"),
  stale: t("audit.superseded"),
  completed: t("record.completed"),
  revoked: t("audit.revoked"),
  deleted: t("audit.deleted"),
  enabled: t("audit.enabled"),
  "imported; review required": t("audit.importedReview"),
  "partial; review import report": t("audit.partialReview"),
})

export function auditValueLabel(field: "operation" | "outcome", value: string) {
  const names = field === "operation" ? operationNames() : outcomeNames()
  return Object.hasOwn(names, value) ? (names[value] ?? value) : value
}

export function groupActivity(entries: AuditEntry[]) {
  const groups: AuditEntry[][] = []
  const related = (entry: AuditEntry) =>
    entry.operation === "settings.apply" ||
    [
      "settings.update",
      "settings.shared-policy",
      "chat.model.update",
      "chat.access.approve",
      "mcp.update",
      "mcp.delete",
      "provider.credential",
      "providers.import",
      "provider.oauth.complete",
    ].includes(entry.operation)
  for (const entry of entries) {
    const last = groups.at(-1)
    if (
      last &&
      last[0]?.revision === entry.revision &&
      related(entry) &&
      last.every(related) &&
      (entry.operation === "settings.apply" ||
        last.every(
          (previous) => previous.operation === "settings.apply" || previous.target === entry.target,
        ))
    )
      last.push(entry)
    else groups.push([entry])
  }
  return groups
}

function AuditRecord({
  entry,
  dateFormat,
}: {
  entry: AuditEntry
  dateFormat: Intl.DateTimeFormat
}) {
  if (typeof entry.time !== "number" || !Number.isFinite(entry.time)) {
    throw new Error("Audit record time is missing or invalid.")
  }
  const time = new Date(entry.time)
  return (
    <Flex direction="column" gap="2" className="activity-record">
      <dl className="audit-record-fields">
        <div>
          <dt>{t("audit.timestamp")}</dt>
          <dd>
            <time dateTime={time.toISOString()}>{dateFormat.format(time)}</time>
          </dd>
        </div>
        <div>
          <dt>{t("audit.actor")}</dt>
          <dd>{entry.actor}</dd>
        </div>
        <div>
          <dt>{t("audit.action")}</dt>
          <dd>{auditValueLabel("operation", entry.operation)}</dd>
        </div>
        <div>
          <dt>{t("audit.target")}</dt>
          <dd>
            <Code variant="ghost">{entry.target}</Code>
          </dd>
        </div>
        <div>
          <dt>{t("audit.result")}</dt>
          <dd>
            <StatusLabel
              tone={
                entry.outcome === "failed"
                  ? "danger"
                  : entry.outcome === "applied"
                    ? "success"
                    : "neutral"
              }
            >
              {auditValueLabel("outcome", entry.outcome)}
            </StatusLabel>
          </dd>
        </div>
      </dl>
      <Disclosure title={t("audit.rawRecord")}>
        <Prose size="2">{t("audit.revisionNotice", { revision: entry.revision })}</Prose>
        <pre>{JSON.stringify(entry, null, 2)}</pre>
      </Disclosure>
    </Flex>
  )
}

export function Activity({ entries }: { entries: AuditEntry[] }) {
  if (!entries.length)
    return (
      <Text as="p" size="2" color="gray" className="empty-state">
        {t("audit.noRecords")}
      </Text>
    )
  const dateFormat = new Intl.DateTimeFormat(getLocale(), {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "shortOffset",
  })
  return (
    <ol className="activity" aria-label={t("audit.activity")}>
      {groupActivity(entries).map((group) => (
        <li
          key={group[0]?.id}
          className="activity-group"
          data-outcome={
            group.some((entry) => entry.outcome === "failed") ? "failed" : group[0]?.outcome
          }
        >
          {group.length === 1 ? (
            group[0] && <AuditRecord entry={group[0]} dateFormat={dateFormat} />
          ) : (
            <>
              <Flex
                align="center"
                justify="between"
                gap="2"
                wrap="wrap"
                className="activity-group-heading"
              >
                <Text size="2" weight="medium">
                  {countText(group.length, "save/application record")} ·{" "}
                  {group[0] && dateFormat.format(group[0].time)}
                </Text>
                <Flex gap="2" wrap="wrap">
                  {[...new Set(group.map((entry) => entry.outcome))].map((outcome) => (
                    <Badge
                      key={outcome}
                      color={outcome === "failed" ? "red" : outcome === "applied" ? "teal" : "gray"}
                    >
                      {auditValueLabel("outcome", outcome)}
                    </Badge>
                  ))}
                </Flex>
              </Flex>
              <Text as="p" size="2" color="gray">
                {t("audit.failedNotice", {
                  count: countText(
                    group.filter((entry) => entry.outcome === "failed").length,
                    "failed application",
                  ),
                })}
              </Text>
              <details open>
                <summary>{t("audit.individualRecords")}</summary>
                <ul className="activity-group-records">
                  {group.map((entry) => (
                    <li key={entry.id}>
                      <AuditRecord entry={entry} dateFormat={dateFormat} />
                    </li>
                  ))}
                </ul>
              </details>
            </>
          )}
        </li>
      ))}
    </ol>
  )
}
