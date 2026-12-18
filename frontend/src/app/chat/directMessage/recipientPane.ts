/**
 * TASK-3408: whether a bot's chat is open in a split pane, so a "Sent to …"
 * notice for a `/msg` to it would only repeat what is already on screen.
 */

/** The recipient's chat is open in another split pane, so a "Sent" notice is redundant. */
export function recipientPaneOpen(slug: string, root: Pick<Document, "querySelector"> | null =
  typeof document === "undefined" ? null : document): boolean {
  return !!root?.querySelector(`[data-chat-pane="${CSS.escape(slug)}"]`);
}
