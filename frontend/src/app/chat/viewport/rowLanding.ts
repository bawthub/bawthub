/** Gap above a top-aligned row, so its first line and ring clear the header. */
const TALL_TOP_MARGIN = 16;

/**
 * How far to scroll so a jumped-to row lands well: centered, or top-aligned
 * when it is too tall to center without hiding its start. Measured from real
 * rects, because the virtualizer's height cache may still hold estimates.
 */
export function rowLanding(el: HTMLElement, row: HTMLElement): { tall: boolean; delta: number; height: number } {
  const rowRect = row.getBoundingClientRect();
  const containerRect = el.getBoundingClientRect();
  const height = rowRect.bottom - rowRect.top;
  // 0.9: a centered near-full row buries its start too.
  const tall = height > el.clientHeight * 0.9;
  const delta = tall
    ? rowRect.top - (containerRect.top + TALL_TOP_MARGIN)
    : (rowRect.top + rowRect.bottom - containerRect.top - containerRect.bottom) / 2;
  return { tall, delta, height };
}
