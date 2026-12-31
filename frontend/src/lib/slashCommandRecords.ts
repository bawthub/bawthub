import type { ActionArg } from "./appActionTypes";

/** A saved command's argument: a hint, never a list to pick from. */
export type SlashArg = Pick<ActionArg, "name" | "placeholder" | "required">;

/** API/DB record shape (icon is a name string). */
export interface SlashCommandRecord {
  id: string;
  trigger: string;
  title: string;
  description: string;
  template: string;
  promptShort?: string | null;
  color: string;
  icon: string;
  args?: SlashArg[] | null;
  /** App action this command runs instead of inserting `template`. */
  actionId?: string | null;
  sortOrder: number;
}

/** What the API returns; `mergeSlashCommands` turns it into the menu's list. */
export interface SavedSlashCommands {
  commands: SlashCommandRecord[];
  /** Ids of the built-ins this install removed or replaced. */
  removed: string[];
}

const BUILT_IN_PREFIX = "builtin:";

/** The id the API knows a built-in by; editing or deleting it goes through the same routes. */
export const builtInCommandId = (actionId: string) => `${BUILT_IN_PREFIX}${actionId}`;

/** The action id of a built-in's command id, or null for a saved row. */
export const builtInActionId = (commandId: string) =>
  commandId.startsWith(BUILT_IN_PREFIX) ? commandId.slice(BUILT_IN_PREFIX.length) : null;
