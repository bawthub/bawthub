/** Experimental placement of the live notification row (TASK-2423).
 * `overlay` (default) sits on the top bar; `below` sits just under it and the
 * docked reasoning drawer moves down by `--event-row-offset` to follow it. */
export type NotificationPlacement = "overlay" | "below";

export const NOTIFICATION_PLACEMENT_PREF = "notifications.placement";
/** Set on <html> only while a below-bar row is showing; read by reasoning. */
export const EVENT_ROW_OFFSET_VAR = "--event-row-offset";

export function normalizePlacement(value: unknown): NotificationPlacement {
  return value === "below" ? "below" : "overlay";
}
