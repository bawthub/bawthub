import { calculateCollapsedDrawerWidth } from "../reasoning/topDrawerWidth";

/** Size the dock from its collapsed summary, plus the longest row when open. */
export function calculateChangedFilesDockWidth(
  availableWidth: number,
  summaryWidth: number,
  expandedPathWidth: number | null,
): number {
  return calculateCollapsedDrawerWidth(
    availableWidth,
    Math.max(summaryWidth, expandedPathWidth ?? 0),
  );
}
