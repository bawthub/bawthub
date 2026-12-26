/**
 * Where each tile goes: in order, into the column that is shortest so far (the
 * leftmost of equals). A tile's place depends only on the tiles before it, so
 * adding more at the end moves nothing.
 */
export function placeTiles(heights: number[], columns: number, gap: number): { spots: { column: number; top: number }[]; height: number } {
  const ends = new Array<number>(columns).fill(0);
  const spots = heights.map((height) => {
    const top = Math.min(...ends);
    const column = ends.indexOf(top);
    ends[column] = top + height + gap;
    return { column, top };
  });
  return { spots, height: Math.max(0, ...ends) };
}
