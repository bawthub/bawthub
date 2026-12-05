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
/** Marks the primary menu's link row; a row overlaying the bar must not cover
 * any link, so the lane starts after the row's right edge. */
export const HEADER_NAV_LINKS_ATTR = "data-app-nav-links";
/** Gap kept between the event lane and the header controls or nav links. */
export const HEADER_CONTROLS_GAP = 8;
/** Narrowest lane still worth centring on the true centre; below this the
 * lane keeps the left edge and gives way only on the right. */
export const MIN_CENTRED_LANE = 400;
/** Narrowest lane that still holds one relay pill; narrower and the row
 * leaves the bar for its own row under the menus. */
export const MIN_PILL_LANE = 220;

/**
 * Horizontal insets for the live event lane. `edge` is the symmetric rail
 * clearance; `headerLeft` is the left edge of the leftmost on-screen header
 * control and `navRight` the right edge of the menu's links, each null when
 * the row doesn't share the bar with them. The lane is the bar's free space:
 * centred while it can be, otherwise between the links and the controls, and
 * the ticker folds pills to fit. `fits` is false when not even one pill fits.
 */
export function eventLaneInsets(
  viewportWidth: number,
  edge: number,
  headerLeft: number | null,
  navRight: number | null = null,
): { left: number; right: number; fits: boolean } {
  const right = headerLeft == null || headerLeft >= viewportWidth
    ? edge
    : Math.max(edge, viewportWidth - headerLeft + HEADER_CONTROLS_GAP);
  const left = navRight == null || navRight <= 0 ? edge : Math.max(edge, navRight + HEADER_CONTROLS_GAP);
  const fits = viewportWidth - left - right >= MIN_PILL_LANE;
  const centred = Math.max(left, right);
  if (viewportWidth - 2 * centred >= MIN_CENTRED_LANE) return { left: centred, right: centred, fits };
  return { left, right, fits };
}
