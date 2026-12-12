/** TASK-2981: the call bar's button grid fills whatever size the bar is resized to. */
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

export const MIN_CALL_BUTTON = 44;
/** The wide layout is four by two: the bar never goes past four across. */
export const MAX_CALL_COLS = 4;
const GAP = 4;

/** Even columns for `n` buttons in `width` px: as many as fit, then evened out
 *  over the rows (7 → 4+3, never 5+2), and the last button spans the gap left
 *  in its row so the grid has no empty cells. */
export function balancedGrid(width: number, n: number): { cols: number; lastSpan: number } {
  if (n <= 0) return { cols: 1, lastSpan: 1 };
  const fit = Math.max(1, Math.min(n, MAX_CALL_COLS, Math.floor((width + GAP) / (MIN_CALL_BUTTON + GAP))));
  const rows = Math.ceil(n / fit);
  const cols = Math.ceil(n / rows);
  return { cols, lastSpan: cols * rows - n + 1 };
}

/** Watches only the row's own size, so a still bar does no work. */
export function useBalancedGrid(rowRef: RefObject<HTMLDivElement | null>) {
  const [grid, setGrid] = useState({ cols: 0, lastSpan: 1 });
  const width = useRef(0);
  const count = useRef(-1);
  const watched = useRef<{ row: HTMLDivElement; ro: ResizeObserver | null } | null>(null);
  const apply = (row: HTMLDivElement) => {
    const next = balancedGrid(width.current, row.children.length);
    setGrid((g) => (g.cols === next.cols && g.lastSpan === next.lastSpan ? g : next));
  };
  // The bar mounts empty until a call starts, so the row can appear on a later
  // render: measure it before paint the first time it shows up (TASK-2981,
  // the bar jumping through sizes on call start), then watch only its size.
  // Buttons that come and go (speaker, replay) change the count: a cheap
  // child count after each render, no layout read and no DOM observer.
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (watched.current && watched.current.row !== row) { watched.current.ro?.disconnect(); watched.current = null; count.current = -1; }
    if (!row) return;
    if (!watched.current) {
      width.current = row.clientWidth;
      const ro = typeof ResizeObserver === "function"
        ? new ResizeObserver((entries) => {
          width.current = entries[0]?.contentRect.width ?? row.clientWidth;
          // Observers run after layout but before paint: commit now so the
          // first painted frame already has the right column count.
          flushSync(() => apply(row));
        })
        : null;
      ro?.observe(row);
      watched.current = { row, ro };
    }
    const n = row.children.length;
    if (n !== count.current) { count.current = n; apply(row); }
  });
  useLayoutEffect(() => () => { watched.current?.ro?.disconnect(); watched.current = null; }, []);
  return grid;
}
