/** TASK-2981: the call bar's button grid fills whatever size the bar is resized to. */
import { useLayoutEffect, useRef, useState, type RefObject } from "react";

export const MIN_CALL_BUTTON = 44;
const GAP = 4;

/** Even columns for `n` buttons in `width` px: as many as fit, then evened out
 *  over the rows (7 → 4+3, never 5+2), and the last button spans the gap left
 *  in its row so the grid has no empty cells. */
export function balancedGrid(width: number, n: number): { cols: number; lastSpan: number } {
  if (n <= 0) return { cols: 1, lastSpan: 1 };
  const fit = Math.max(1, Math.min(n, Math.floor((width + GAP) / (MIN_CALL_BUTTON + GAP))));
  const rows = Math.ceil(n / fit);
  const cols = Math.ceil(n / rows);
  return { cols, lastSpan: cols * rows - n + 1 };
}

/** Watches only the row's own size, so a still bar does no work. */
export function useBalancedGrid(rowRef: RefObject<HTMLDivElement | null>) {
  const [grid, setGrid] = useState({ cols: 0, lastSpan: 1 });
  const width = useRef(0);
  const count = useRef(-1);
  const apply = (row: HTMLDivElement) => {
    const next = balancedGrid(width.current, row.children.length);
    setGrid((g) => (g.cols === next.cols && g.lastSpan === next.lastSpan ? g : next));
  };
  // Buttons that come and go (speaker, replay) change the count: a cheap
  // child count after each render, no layout read and no DOM observer.
  useLayoutEffect(() => {
    const row = rowRef.current;
    const n = row?.children.length ?? -1;
    if (row && n !== count.current) { count.current = n; apply(row); }
  });
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    width.current = row.clientWidth;
    apply(row);
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver((entries) => { width.current = entries[0]?.contentRect.width ?? row.clientWidth; apply(row); });
    ro.observe(row);
    return () => ro.disconnect();
  }, [rowRef]);
  return grid;
}
