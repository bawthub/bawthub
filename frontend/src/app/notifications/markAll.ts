/**
 * Whether the notification center's "Mark all" button is disabled. It clears
 * health alerts, unread notifications and the bot rail's unread dots
 * (TASK-1593), so any one of them keeps it enabled. Feed loading only gates
 * the notification count, which may be stale until the feed arrives.
 */
export function markAllDisabled(input: {
  healthAlertCount: number;
  unreadCount: number;
  isLoading: boolean;
  botRailUnread: boolean;
}): boolean {
  if (input.healthAlertCount > 0 || input.botRailUnread) return false;
  return input.unreadCount === 0 || input.isLoading;
}
