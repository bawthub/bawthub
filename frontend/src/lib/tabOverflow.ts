// Priority+ tabs (TASK-1514): show the tabs that fit, in order, and put the
// rest behind a "More" menu. The active tab always shows, so the page you are
// on is never hidden inside the menu. Pure, so it is unit-tested; the strip
// measures the widths (SectionTabStrip).

/** Sub-pixel rounding slack, so tabs that fit to the pixel do not overflow. */
const FIT_SLACK_PX = 1;

export interface TabFit {
  /** Indexes shown in the strip, in order. */
  visible: number[];
  /** Indexes behind More, in order; empty when everything fits. */
  overflow: number[];
}

export function fitTabs({
  widths,
  active,
  moreWidth,
  available,
  gap,
}: {
  widths: readonly number[];
  /** The active tab's index, or -1. */
  active: number;
  moreWidth: number;
  available: number;
  gap: number;
}): TabFit {
  const all = widths.map((_, index) => index);
  const total = widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, widths.length - 1);
  if (total <= available + FIT_SLACK_PX) return { visible: all, overflow: [] };

  // Room for the tabs once More (and the gap before it) is placed.
  const budget = available + FIT_SLACK_PX - moreWidth - gap;
  const shown = new Set<number>();
  let used = 0;
  if (active >= 0 && active < widths.length) {
    shown.add(active);
    used = widths[active];
  }
  for (const index of all) {
    if (shown.has(index)) continue;
    const cost = widths[index] + (shown.size > 0 ? gap : 0);
    // Stop at the first tab that does not fit, so the strip keeps menu order.
    if (used + cost > budget) break;
    shown.add(index);
    used += cost;
  }
  return {
    visible: all.filter((index) => shown.has(index)),
    overflow: all.filter((index) => !shown.has(index)),
  };
}

/** A fit and the tab list it was measured for. */
export interface MeasuredTabFit {
  key: string;
  fit: TabFit;
}

/** Identifies a tab list: a fit's indexes only mean something for this list. */
export function tabFitKey(tabs: readonly { id: string }[]): string {
  return tabs.map((tab) => tab.id).join("\n");
}

/**
 * Split `tabs` by a measured fit. A fit measured for another list (tabs added,
 * removed or reordered since) is ignored and every tab shows, until the strip
 * measures the new list before paint.
 */
export function applyTabFit<T extends { id: string }>(
  tabs: readonly T[],
  measured: MeasuredTabFit | null,
): { visible: T[]; overflow: T[] } {
  if (!measured || measured.key !== tabFitKey(tabs)) return { visible: [...tabs], overflow: [] };
  return {
    visible: measured.fit.visible.map((index) => tabs[index]),
    overflow: measured.fit.overflow.map((index) => tabs[index]),
  };
}
