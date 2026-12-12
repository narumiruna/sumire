import { AdminError, type AdminStore } from "../admin/store.js"
import { type ProjectOwner, threeProjectToolName, validProjectOwner } from "./types.js"

export function assertThreeProjectAccess(
  control: Pick<AdminStore, "allowsTool">,
  owner: ProjectOwner,
): void {
  if (!validProjectOwner(owner) || !control.allowsTool(owner.chatId, threeProjectToolName))
    throw new AdminError(403, "Project access is unavailable")
}
