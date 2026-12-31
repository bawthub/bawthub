/** TASK-4901: how a message that joins a waiting one reads there (llm-bawt joins the same way). */
export const joinText = (...parts: string[]): string => parts.filter((part) => part.trim()).join("\n\n");

/** `text` is `before` with more joined to its end. */
export const isGrownFrom = (text: string, before: string): boolean =>
  text !== before && (!before.trim() || text.startsWith(`${before}\n\n`));
