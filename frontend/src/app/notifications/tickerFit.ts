/** How many of the OLDEST live notices fold behind the first visible pill.
 * Widths are oldest → newest; the newest always shows. The count is an overlay
 * on that pill, so it never takes up width or moves the centred group. */
export function foldedTickerCount(
  widths: readonly number[],
  available: number,
  gap: number,
): number {
  const total = widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, widths.length - 1);
  if (total <= available) return 0;
  let used = 0;
  let shown = 0;
  for (let i = widths.length - 1; i >= 0; i--) {
    const next = used + (shown > 0 ? gap : 0) + widths[i];
    if (shown > 0 && next > available) break;
    used = next;
    shown++;
  }
  return widths.length - shown;
}
