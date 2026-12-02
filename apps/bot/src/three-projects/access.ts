import { AdminError, type AdminStore } from "../admin/store.js"
import { type ProjectOwner, threeProjectToolName } from "./types.js"

export function assertThreeProjectAccess(
  control: Pick<AdminStore, "allowsTool">,
  owner: ProjectOwner,
): void {
  if (
    !Number.isSafeInteger(owner.userId) ||
    owner.userId <= 0 ||
    owner.chatId !== owner.userId ||
    !control.allowsTool(owner.chatId, threeProjectToolName)
  )
    throw new AdminError(403, "Project access is unavailable")
}
