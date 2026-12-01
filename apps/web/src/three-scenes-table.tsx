import type { ThreeSceneAdminRow } from "@narumitw/sumire-contracts/three-scenes"
import { DotsHorizontalIcon } from "@radix-ui/react-icons"
import { Badge, Button, DropdownMenu, Flex } from "@radix-ui/themes"
import { getLocale, type MessageKey, t } from "./i18n.js"

export const sceneStatusLabels = {
  published: "threeScenes.published",
  unpublished: "threeScenes.unpublished",
} as const

const columns = [
  ["scene", "threeScenes.scene"],
  ["status", "threeScenes.status"],
  ["created", "threeScenes.created"],
  ["updated", "threeScenes.updated"],
  ["actions", "threeScenes.actions"],
] as const satisfies ReadonlyArray<readonly [string, MessageKey]>

export function ThreeScenesTable({
  items,
  headingId,
  menuId,
  saving,
  onCopy,
  onConfirm,
}: {
  items: ThreeSceneAdminRow[]
  headingId: string
  menuId(sceneId: string): string
  saving: boolean
  onCopy(scene: ThreeSceneAdminRow): void
  onConfirm(scene: ThreeSceneAdminRow): void
}) {
  const column = (name: (typeof columns)[number][0]) => `${headingId}-${name}`
  const dateFormat = new Intl.DateTimeFormat(getLocale(), {
    dateStyle: "medium",
    timeStyle: "short",
  })
  return (
    <table className="issues-list-table three-scenes-table" aria-labelledby={headingId}>
      {/* biome-ignore lint/a11y/noRedundantRoles: Preserve header semantics in the stacked layout. */}
      <thead className="issues-list-head" role="rowgroup">
        <tr>
          {columns.map(([name, label]) => (
            <th key={name} id={column(name)} scope="col">
              {t(label)}
            </th>
          ))}
        </tr>
      </thead>
      {/* biome-ignore lint/a11y/noRedundantRoles: Preserve table semantics in the stacked layout. */}
      <tbody role="rowgroup">
        {items.map((scene) => {
          const row = `${headingId}-${scene.id}`
          const published = scene.status === "published"
          const title = { title: scene.title }
          return (
            // biome-ignore lint/a11y/noRedundantRoles: Preserve row semantics in the stacked layout.
            <tr key={scene.id} role="row">
              <th
                scope="row"
                // biome-ignore lint/a11y/noRedundantRoles: Preserve row-header semantics in the stacked layout.
                role="rowheader"
                id={row}
                headers={column("scene")}
                aria-labelledby={`${row}-title`}
                aria-describedby={`${row}-id`}
              >
                <span id={`${row}-title`}>{scene.title}</span>
                <span className="issues-list-meta" id={`${row}-id`}>
                  {scene.id}
                </span>
              </th>
              {/* biome-ignore lint/a11y/noRedundantRoles: Preserve cell semantics in the stacked layout. */}
              <td role="cell" headers={`${row} ${column("status")}`}>
                <MobileLabel label="threeScenes.status" />
                <Badge color={published ? "green" : "gray"} variant="soft">
                  {t(sceneStatusLabels[scene.status])}
                </Badge>
              </td>
              {/* biome-ignore lint/a11y/noRedundantRoles: Preserve cell semantics in the stacked layout. */}
              <td role="cell" headers={`${row} ${column("created")}`}>
                <MobileLabel label="threeScenes.created" />
                <time dateTime={scene.createdAt}>
                  {dateFormat.format(new Date(scene.createdAt))}
                </time>
              </td>
              {/* biome-ignore lint/a11y/noRedundantRoles: Preserve cell semantics in the stacked layout. */}
              <td role="cell" headers={`${row} ${column("updated")}`}>
                <MobileLabel label="threeScenes.updated" />
                <time dateTime={scene.updatedAt}>
                  {dateFormat.format(new Date(scene.updatedAt))}
                </time>
              </td>
              {/* biome-ignore lint/a11y/noRedundantRoles: Preserve cell semantics in the stacked layout. */}
              <td role="cell" headers={`${row} ${column("actions")}`}>
                <MobileLabel label="threeScenes.actions" />
                <Flex className="three-scenes-row-actions" gap="2" wrap="wrap" align="center">
                  {published && (
                    <>
                      <Button asChild size="2" variant="soft">
                        <a
                          href={scene.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={t("threeScenes.openName", title)}
                        >
                          {t("threeScenes.open")}
                        </a>
                      </Button>
                      <Button
                        type="button"
                        size="2"
                        variant="outline"
                        disabled={saving}
                        aria-label={t("threeScenes.copyName", title)}
                        onClick={() => onCopy(scene)}
                      >
                        {t("threeScenes.copy")}
                      </Button>
                    </>
                  )}
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger>
                      <Button
                        type="button"
                        id={menuId(scene.id)}
                        size="2"
                        variant="ghost"
                        aria-label={t("threeScenes.more", title)}
                        title={t("threeScenes.more", title)}
                      >
                        <DotsHorizontalIcon aria-hidden />
                      </Button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content align="end">
                      <DropdownMenu.Item
                        color={published ? "red" : undefined}
                        disabled={saving}
                        onSelect={() => onConfirm(scene)}
                      >
                        {t(published ? "threeScenes.unpublish" : "threeScenes.restore")}
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Root>
                </Flex>
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function MobileLabel({ label }: { label: MessageKey }) {
  return (
    <span className="issues-list-label" aria-hidden="true">
      {t(label)}
    </span>
  )
}
