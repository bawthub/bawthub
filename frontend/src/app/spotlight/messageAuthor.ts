/**
 * A message result's author line (TASK-1409). The provider's `title` is the
 * attributed author; the bot is only the conversation the message lives in.
 * Returns the author to print beside the conversation chip, or null only when
 * the attributed identity IS the conversation's bot (the chip already names
 * it). Identity, never display name: a user named "Snark" is still a user.
 */
export function messageAuthorLabel(
  result: { title: string; author?: { type: string; id: string } },
  botSlug: string,
): string | null {
  const { author } = result;
  if (author?.type === "bot" && author.id === botSlug) return null;
  return result.title.trim() || "Unknown";
}
