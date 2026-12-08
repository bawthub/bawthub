import { accountPreferenceDefault } from "@/lib/productDefaults";

/** Shared with ReasoningTopDrawer's saved height. */
export const TOP_DRAWER_MAX_HEIGHT_KEY = "chat-reasoning-dock-max-height-vh";
export const DEFAULT_TOP_DRAWER_MAX_HEIGHT_VH = accountPreferenceDefault(TOP_DRAWER_MAX_HEIGHT_KEY, 12);
// The body also keeps a local one-line/touch-handle minimum in ReasoningTopDrawer.
// This cap must not double as collapse: the header chevron owns that state.
export const MIN_TOP_DRAWER_MAX_HEIGHT_VH = 5;
export const MAX_TOP_DRAWER_MAX_HEIGHT_VH = 80;
export const TOP_DRAWER_HEIGHT_STEP_VH = 5;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

export function normalizeTopDrawerMaxHeightVh(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_TOP_DRAWER_MAX_HEIGHT_VH;
  }
  return Math.round(clamp(
    value,
    MIN_TOP_DRAWER_MAX_HEIGHT_VH,
    MAX_TOP_DRAWER_MAX_HEIGHT_VH,
  ));
}

export function resizeTopDrawerMaxHeightVh(
  startHeightVh: number,
  pointerDeltaY: number,
  viewportHeight: number,
): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return normalizeTopDrawerMaxHeightVh(startHeightVh);
  }
  return normalizeTopDrawerMaxHeightVh(
    startHeightVh + (pointerDeltaY / viewportHeight) * 100,
  );
}

export function stepTopDrawerMaxHeightVh(
  currentHeightVh: number,
  direction: "increase" | "decrease",
): number {
  const delta = direction === "increase"
    ? TOP_DRAWER_HEIGHT_STEP_VH
    : -TOP_DRAWER_HEIGHT_STEP_VH;
  return normalizeTopDrawerMaxHeightVh(currentHeightVh + delta);
}
