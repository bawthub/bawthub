/**
 * Notification kind (TASK-2066): which writer produced a bell entry. Mirrors
 * the `NotificationKind` Prisma enum. Client-safe.
 */

export const NOTIFICATION_KINDS = ["bot_reply", "push", "approval", "agent_task", "alert", "other"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export function isNotificationKind(value: unknown): value is NotificationKind {
  return typeof value === "string" && (NOTIFICATION_KINDS as readonly string[]).includes(value);
}

/** Kind for a POST /api/notifications entry, from the type its caller stores in metadata. */
export function kindFromMetadata(metadata: unknown): NotificationKind {
  const type = metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>).type : undefined;
  return type === "approval" || type === "agent_task" || type === "push" ? type : "other";
}
