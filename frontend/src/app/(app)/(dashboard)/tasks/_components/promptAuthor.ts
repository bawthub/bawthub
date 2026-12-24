// TASK-3851: a card's prompt line names whoever wrote it. Bots, the task board
// and Setup start turns too, and those must never read as the viewer's words.

import { canonicalMessageAuthor } from "@/app/chat/messageAuthor";

export interface PromptAuthor { entityType: string | null; entityId: string | null }

/** The turn log's `trigger_author`, or null when it's missing or malformed. */
export function promptAuthorFrom(raw: unknown): PromptAuthor | null {
  if (!raw || typeof raw !== "object") return null;
  const { entity_type: entityType, entity_id: entityId } = raw as Record<string, unknown>;
  return typeof entityType === "string" && typeof entityId === "string" ? { entityType, entityId } : null;
}

/** The slug of the bot that wrote the prompt, or null for a person or the system. */
export function promptBot(author: PromptAuthor | null | undefined): string | null {
  return author?.entityType === "bot" && author.entityId !== "system" ? author.entityId : null;
}

/** The line's label, or null for a prompt chat hides too (Setup's introduction). */
export function promptLabel(author: PromptAuthor | null | undefined, viewerId: string, botName: (slug: string) => string | undefined): string | null {
  const type = author?.entityType;
  const id = author?.entityId;
  if (!type || !id) return "Prompt";
  if (type === "system") return id === "setup-orientation" ? null : "System";
  if (type === "bot") return id === "system" ? "System" : botName(id) ?? canonicalMessageAuthor("bot", id).displayName;
  return id.toLowerCase() === viewerId.trim().toLowerCase() ? "You" : canonicalMessageAuthor("user", id).displayName;
}
