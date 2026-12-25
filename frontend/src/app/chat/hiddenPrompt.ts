import type { Message } from "./messageTypes";

/**
 * A prompt the chat never shows, only the bot's reply to it: the first-run
 * introduction, and a reminder the user asked for (TASK-4087). The row stays in
 * the store as its turn's anchor.
 */
export function isHiddenPrompt(message: Message): boolean {
  if (message.role !== "user") return false;
  const author = message.author;
  return message.scheduler?.for_user === true
    || (author?.entityType === "system" && author.entityId === "setup-orientation");
}
