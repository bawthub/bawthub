// Fold a bar by its measured width (TASK-1514), not by viewport breakpoints.
//
// A bar has a ladder of layouts, level 0 (everything spelled out) to `max`
// (everything folded). It shows the lowest level whose content fits the bar.
// Each level's required width is measured while the bar shows it, so the
// ladder never guesses widths: it climbs while the content overflows, and
// steps back down when the level below is known to fit (or was never measured
// since the content last changed, in which case it tries it once).
//
// Measuring happens in layout effects and in ResizeObserver callbacks under
// flushSync, so a level that does not fit is never painted.

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

/** Sub-pixel rounding slack, so a bar that fits to the pixel does not fold. */
const FIT_SLACK_PX = 1;

/**
 * The next level to show. `required[level]` is the content width at that
 * level when measured, else undefined.
 */
export function nextFoldLevel({
  level,
  max,
  available,
  required,
}: {
  level: number;
  max: number;
  available: number;
  required: ReadonlyArray<number | undefined>;
}): number {
  const current = Math.min(Math.max(level, 0), Math.max(max, 0));
  const need = required[current];
  if (need !== undefined && need > available + FIT_SLACK_PX) {
    return current < max ? current + 1 : current;
  }
  if (current > 0) {
    const lower = required[current - 1];
    if (lower === undefined || lower <= available + FIT_SLACK_PX) return current - 1;
  }
  return current;
}

/**
 * Record a measurement. When the current level's width changed (the content
 * changed, not the bar), the other levels' widths are stale and dropped.
 */
export function recordFoldWidth(
  required: ReadonlyArray<number | undefined>,
  level: number,
  width: number,
): Array<number | undefined> {
  const previous = required[level];
  const stale = previous !== undefined && Math.abs(previous - width) > FIT_SLACK_PX;
  const next = stale ? [] : [...required];
  next[level] = width;
  return next;
}

/**
 * The row's width with nothing stretched: its max-content width. Growing
 * items must set a width equal to their minimum (`w-40 grow`), so their
 * max-content contribution is that minimum. The style swap and restore happen
 * before anything paints or a ResizeObserver gathers sizes.
 */
export function intrinsicWidth(row: HTMLElement): number {
  const { width, minWidth } = row.style;
  row.style.width = "max-content";
  row.style.minWidth = "0px";
  const measured = row.getBoundingClientRect().width;
  row.style.width = width;
  row.style.minWidth = minWidth;
  return measured;
}

/**
 * The fold level for a bar: `scroller` is the bar's clipping box, `row` its
 * content. `max` 0 turns folding off.
 */
export function useFoldLadder(
  scroller: RefObject<HTMLElement | null>,
  row: RefObject<HTMLElement | null>,
  max: number,
): number {
  const [level, setLevel] = useState(0);
  const required = useRef<Array<number | undefined>>([]);
  const current = Math.min(level, Math.max(max, 0));

  // Measured before paint at every level the bar commits, so a level that
  // does not fit moves on at once, and again whenever the bar or its content
  // resizes outside a render here (a window resize, a control's own state).
  useLayoutEffect(() => {
    const box = scroller.current;
    const content = row.current;
    if (!box || !content || max <= 0) return;
    const settle = (sync: boolean) => {
      required.current = recordFoldWidth(required.current, current, intrinsicWidth(content));
      const next = nextFoldLevel({ level: current, max, available: box.clientWidth, required: required.current });
      if (next === current) return;
      // A resize settles before paint too, so the bar never shows a level
      // that overflows.
      if (sync) flushSync(() => setLevel(next));
      else setLevel(next);
    };
    settle(false);
    const observer = new ResizeObserver(() => settle(true));
    observer.observe(box);
    observer.observe(content);
    return () => observer.disconnect();
  }, [scroller, row, max, current]);

  return current;
}
