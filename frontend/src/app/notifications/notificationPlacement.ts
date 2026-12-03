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

/** Marks the fixed top-right controls (search, health, bell, avatar, or the
 * collapsed panel's handle) that a row overlaying the bar must never cover. */
export const HEADER_CONTROLS_ATTR = "data-app-header-controls";
/** Gap kept between the event lane and the header controls. */
export const HEADER_CONTROLS_GAP = 8;
/** Narrowest lane still worth centring on the true centre; below this the
 * lane keeps the left edge and gives way only on the right. */
export const MIN_CENTRED_LANE = 400;

/**
 * Horizontal insets for the live event lane. `edge` is the symmetric rail
 * clearance; `headerLeft` is the left edge of the leftmost on-screen header
 * control, or null when the row doesn't share the bar with them. The lane
 * stays centred while it can; on narrow screens it shifts left rather than
 * collapsing to nothing, and the ticker folds pills to fit.
 */
export function eventLaneInsets(
  viewportWidth: number,
  edge: number,
  headerLeft: number | null,
): { left: number; right: number } {
  if (headerLeft == null || headerLeft >= viewportWidth) return { left: edge, right: edge };
  const clearance = Math.max(edge, viewportWidth - headerLeft + HEADER_CONTROLS_GAP);
  if (viewportWidth - 2 * clearance >= MIN_CENTRED_LANE) return { left: clearance, right: clearance };
  return { left: edge, right: clearance };
}
