export function isNewConversationCommand(value: string): boolean {
  const command = value.trimStart();
  return command === "/new" || /^\/new\s/.test(command);
}

/**
 * A /new with no follow-up message: `/new`, or `/new` plus only a history
 * size (`1h`, `90m`, `7d`, `2w`, `30k`). Mirrors the backend's parse_new_command.
 */
export function isBareNewConversationCommand(value: string): boolean {
  const parts = value.trim().split(/\s+/);
  return parts[0] === "/new" && (parts.length === 1 || (parts.length === 2 && /^(?!0+[mhdwk])\d{1,6}[mhdwk]$/i.test(parts[1])));
}

export function resolveSessionIdForSend(
  value: string,
  sessionId?: string | null,
): string | null {
  return isNewConversationCommand(value) ? null : sessionId ?? null;
}
