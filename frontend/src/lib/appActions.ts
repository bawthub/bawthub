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
  /** Other words Search finds it by. */
  keywords?: readonly string[];
  /** Path prefixes where its shortcut is live; omitted = everywhere. Keeps a
   *  chat-only chord free for a page that uses the same keys (TASK-2928). */
  routePrefixes?: readonly string[];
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
  {
    id: "next-active-bot",
    label: "Next active bot",
    description: "Open the next bot that's working or has an unread reply",
    icon: "lucide:Bot",
    slashIcon: "Bot",
    acceptsText: false,
    routePrefixes: ["/chat"],
  },
  {
    id: "previous-active-bot",
    label: "Previous active bot",
    description: "Open the previous bot that's working or has an unread reply",
    icon: "lucide:Bot",
    slashIcon: "Bot",
    acceptsText: false,
    routePrefixes: ["/chat"],
  },
  {
    id: "stop-playback",
    label: "Stop playback",
    description: "Stop everything being read aloud, including replies waiting their turn",
    icon: "lucide:VolumeX",
    slashIcon: "VolumeX",
    acceptsText: false,
  },
  {
    id: "limits",
    label: "Limits",
    description: "Show balances and subscription limits over the page you're on",
    icon: "lucide:Gauge",
    slashIcon: "Gauge",
    acceptsText: false,
    keywords: ["credit", "quota", "usage"],
  },
] as const satisfies readonly AppActionDefinition[];

export type AppActionId = (typeof APP_ACTIONS)[number]["id"];

export function isAppActionId(value: unknown): value is AppActionId {
  return typeof value === "string" && APP_ACTIONS.some((action) => action.id === value);
}

export function findAppAction(id: unknown): AppActionDefinition | null {
  return APP_ACTIONS.find((action) => action.id === id) ?? null;
}

/** True when an action's shortcut should fire on `pathname`. */
export function appActionAvailableOn(id: unknown, pathname: string): boolean {
  const prefixes = (findAppAction(id) as AppActionDefinition | null)?.routePrefixes;
  return !prefixes || prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}
