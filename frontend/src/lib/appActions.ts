/**
 * First-party app actions (TASK-1694): product features a user can bind to a
 * keyboard shortcut or a slash command. They live in code, not the DB, because
 * each one is an app capability with its own implementation; the DB only
 * stores which binding points at which action id.
 *
 * This module is pure (no React, no store) so the Hono server can validate
 * stored bindings with it. The client runs an action through
 * `runAppAction` in `src/app/appActions/appActionStore.ts`.
 */

export interface AppActionDefinition {
  id: string;
  label: string;
  description: string;
  /** Navigation icon registry ref, e.g. "lucide:Users". */
  icon: string;
  /** Slash-command icon name (`ICONS` in slashCommands.ts) for new bindings. */
  slashIcon: string;
  /** True when the action takes free text (a slash command's trailing words). */
  acceptsText: boolean;
}

export const APP_ACTIONS = [
  {
    id: "message-bots",
    label: "Message bots",
    description: "Send one message to several agent bots",
    icon: "lucide:Users",
    slashIcon: "Users",
    acceptsText: true,
  },
  {
    id: "feedback",
    label: "Feedback",
    description: "Create a task about the current page",
    icon: "lucide:MessageSquare",
    slashIcon: "MessageSquare",
    acceptsText: true,
  },
] as const satisfies readonly AppActionDefinition[];

export type AppActionId = (typeof APP_ACTIONS)[number]["id"];

export function isAppActionId(value: unknown): value is AppActionId {
  return typeof value === "string" && APP_ACTIONS.some((action) => action.id === value);
}

export function findAppAction(id: unknown): AppActionDefinition | null {
  return APP_ACTIONS.find((action) => action.id === id) ?? null;
}
