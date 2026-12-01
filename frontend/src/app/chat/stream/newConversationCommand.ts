export function isNewConversationCommand(value: string): boolean {
  const command = value.trimStart();
  return command === "/new" || /^\/new\s/.test(command);
}

export function resolveSessionIdForSend(
  value: string,
  sessionId?: string | null,
): string | null {
  return isNewConversationCommand(value) ? null : sessionId ?? null;
}
