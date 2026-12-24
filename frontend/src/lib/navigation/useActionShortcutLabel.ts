import type { AppActionId } from "@/lib/appActions";
import { useNavigationQuery } from "./client";
import { actionShortcutLabel } from "./shortcuts";

/** The key bound to an app action on this computer, for hover titles; null when it has none. */
export function useActionShortcutLabel(id: AppActionId): string | null {
  return actionShortcutLabel(useNavigationQuery().data.shortcuts, id);
}
