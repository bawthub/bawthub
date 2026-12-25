/** Experimental placement of the live notification row (TASK-2423).
 * `overlay` (default) sits on the top bar; `below` sits just under it and the
 * docked reasoning drawer moves down by `--event-row-offset` to follow it. */
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
export type NotificationPlacement = "overlay" | "below";

export const NOTIFICATION_PLACEMENT_PREF = ACCOUNT_PREF_KEYS.notificationPlacement;
/** Set on <html> only while a below-bar row is showing; read by reasoning. */
export const EVENT_ROW_OFFSET_VAR = "--event-row-offset";

export function normalizePlacement(value: unknown): NotificationPlacement {
  return value === "below" ? "below" : "overlay";
}

/** Marks the fixed top-right controls (search, health, bell, avatar, or the
 * collapsed panel's handle) that a row overlaying the bar clears when it can. */
export const HEADER_CONTROLS_ATTR = "data-app-header-controls";
/** Gap kept between the event lane and the header controls. */
export const HEADER_CONTROLS_GAP = 8;
/** Narrowest lane worth keeping clear of the header controls. Below this (every
 * phone) the row uses the full width and briefly covers them. */
export const MIN_CLEAR_LANE = 400;

/**
 * Inset of the live event lane, the same on both sides so the row is always
 * centred on the screen, never on the space left beside the controls
 * (TASK-4001). `edge` is the rail clearance; `headerLeft` is the left edge of
 * the leftmost on-screen header control, null when the row doesn't share the
 * bar with them. The ticker folds pills to fit the lane.
 */
export function eventLaneInset(viewportWidth: number, edge: number, headerLeft: number | null): number {
  if (headerLeft == null || headerLeft >= viewportWidth) return edge;
  const clear = Math.max(edge, viewportWidth - headerLeft + HEADER_CONTROLS_GAP);
  return viewportWidth - 2 * clear >= MIN_CLEAR_LANE ? clear : edge;
}
