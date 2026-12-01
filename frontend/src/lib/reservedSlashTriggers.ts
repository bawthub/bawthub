/**
 * Slash triggers the composer handles itself. Custom slash commands may not
 * use them, so a user-defined command can never shadow a built-in. Shared by
 * the client parser and the slash-command API (server/routes/slash-commands.ts).
 */

/** `/msg` and `/m`: send one message to another bot (TASK-1524). Longest first. */
export const DIRECT_MESSAGE_TRIGGERS = ["msg", "m"] as const;

/** True when `trigger` (with or without the leading slash) is reserved. */
export function isReservedSlashTrigger(trigger: string): boolean {
  const t = trigger.trim().replace(/^\/+/, "").toLowerCase();
  return (DIRECT_MESSAGE_TRIGGERS as readonly string[]).includes(t);
}
