import { findAppAction, type AppActionId } from "@/lib/appActions";
import type { ChatActionContext } from "@/lib/appActionTypes";
import { iconFor } from "@/lib/slashCommands";
import { runAppAction } from "../../appActions/appActionStore";
import type { ActionTileConfig } from "./ActionTile";

/**
 * The Menu tile of an app action (TASK-4896): its words, icon and what it does
 * come from the action list; `tile` adds its place and any live wording.
 */
export function appActionTile(
  id: AppActionId,
  chat: ChatActionContext,
  close: () => void,
  tile: Partial<ActionTileConfig>,
): ActionTileConfig {
  const action = findAppAction(id)!;
  return {
    key: id,
    icon: iconFor(action.icon),
    iconColor: action.color,
    label: action.label,
    shortLabel: action.shortLabel,
    title: action.description,
    disabled: !chat.botId || !!action.unavailable?.(chat),
    onClick: () => { close(); runAppAction(id, { chat }); },
    ...tile,
  };
}
