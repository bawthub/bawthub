/** What sent a delivery. Reminders and the app itself send too, and neither is a
 *  bot: a scheduler's id is a hash, and there is no chat to open for either. */
export function senderKind(sender: string): "bot" | "scheduler" | "system" {
  if (sender.startsWith("scheduler:")) return "scheduler";
  return sender === "system" ? "system" : "bot";
}

/** The name to show for a sender that has no bot record. */
export function senderName(sender: string): string {
  const kind = senderKind(sender);
  return kind === "scheduler" ? "Scheduled" : kind === "system" ? "System" : sender;
}
