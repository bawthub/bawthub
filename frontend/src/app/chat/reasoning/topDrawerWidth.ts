export const COLLAPSED_MINIMUM_WIDTH = 280;
export const COLLAPSED_GROWTH_STEP = 48;
export const COLLAPSED_CHROME_WIDTH = 88;
export const REASONING_DRAWER_MAXIMUM_WIDTH = 1024;
export const DRAWER_EDGE_GAP = 8;
export const DRAWER_RAIL_CLEARANCE = 40;

export interface HorizontalBounds {
  left: number;
  right: number;
}

export interface ElementBounds extends HorizontalBounds {
  top: number;
  bottom: number;
}

export interface DrawerInsets {
  left: number;
  right: number;
}

/**
 * Start at a compact baseline, then grow outward in stable steps as the latest
 * activity status needs more room. The caller centers the result and caps it
 * to the full safe width.
 */
export function calculateCollapsedDrawerWidth(
  availableWidth: number,
  previewWidth: number,
): number {
  if (availableWidth <= 0) return 0;
  const minimumWidth = Math.min(availableWidth, COLLAPSED_MINIMUM_WIDTH);
  const desiredWidth = previewWidth + COLLAPSED_CHROME_WIDTH;
  const steppedWidth = minimumWidth
    + Math.ceil(Math.max(0, desiredWidth - minimumWidth) / COLLAPSED_GROWTH_STEP)
      * COLLAPSED_GROWTH_STEP;
  return Math.min(availableWidth, Math.max(minimumWidth, steppedWidth));
}

/** Keep reasoning responsive to the chat lane without spanning an ultrawide lane. */
export function reasoningDrawerAvailableWidth(availableWidth: number): number {
  return Math.min(availableWidth, REASONING_DRAWER_MAXIMUM_WIDTH);
}

/** Compact width only; the expanded reading surface uses the available pane width. */
export function resolveDrawerWidth(measuredWidth: number | null): string {
  return measuredWidth == null ? `${COLLAPSED_MINIMUM_WIDTH}px` : `${measuredWidth}px`;
}

/**
 * Reserve only controls that actually overlap this chat pane: the floating bot
 * rail on the right, plus any corner buttons the pane itself floats (Unpin,
 * Autopilot, pane switches). A corner control clears the side it sits on.
 */
export function calculateDrawerInsets(
  pane: HorizontalBounds,
  rightControl: HorizontalBounds | null,
  paneControls: readonly HorizontalBounds[] = [],
): DrawerInsets {
  const overlaps = rightControl
    && rightControl.right > pane.left
    && rightControl.left < pane.right;
  let left = DRAWER_EDGE_GAP;
  let right = overlaps ? DRAWER_RAIL_CLEARANCE : DRAWER_EDGE_GAP;
  const middle = (pane.left + pane.right) / 2;
  for (const control of paneControls) {
    if (control.right <= pane.left || control.left >= pane.right) continue;
    if ((control.left + control.right) / 2 >= middle) {
      right = Math.max(right, pane.right - control.left + DRAWER_EDGE_GAP);
    } else {
      left = Math.max(left, control.right - pane.left + DRAWER_EDGE_GAP);
    }
  }
  return { left, right };
}

/** Align flush to this pane's top, or the bottom of a nav that intersects it. */
export function calculateDrawerTop(
  pane: ElementBounds,
  nav: ElementBounds | null,
): number {
  const overlaps = nav && nav.right > pane.left && nav.left < pane.right;
  return overlaps ? Math.max(0, nav.bottom - pane.top) : 0;
}
