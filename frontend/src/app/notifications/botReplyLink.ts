/** A bot-reply entry opens its chat at the reply, not just the chat's tail. */
export function botReplyLink(botId: string, metadata: Record<string, unknown> | null | undefined): string {
  const base = `/chat/${encodeURIComponent(botId)}`;
  const messageId = metadata?.messageId;
  return typeof messageId === "string" && messageId ? `${base}?message=${encodeURIComponent(messageId)}` : base;
}
