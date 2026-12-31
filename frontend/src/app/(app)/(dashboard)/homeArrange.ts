/** Editing Home (TASK-4712): which column each Half stands in, and where a dragged section lands. */
import type { Side, Sides } from "@/lib/homeWidgets";

/** A stretch of Home: one Full section, or two columns of Halves that each stack on their own. */
export type Band<Id> = { full: Id } | Record<Side, Id[]>;

/** `sides` with one for every Half in `shown`: a new one joins the shorter column, the left when they are even. */
export function fillSides<Id extends string>(shown: readonly Id[], isHalf: (id: Id) => boolean, sides: Sides<Id>): Sides<Id> {
  const filled = { ...sides };
  for (const band of homeBands(shown, isHalf, sides)) {
    if ("full" in band) continue;
    const run = shown.filter((id) => band.left.includes(id) || band.right.includes(id));
    const count = (side: Side) => run.filter((id) => filled[id] === side).length;
    for (const id of run) filled[id] ??= count("left") > count("right") ? "right" : "left";
  }
  return filled;
}

/** Home on a wide screen. A Full section ends the columns above it, and fresh ones start below. */
export function homeBands<Id extends string>(shown: readonly Id[], isHalf: (id: Id) => boolean, sides: Sides<Id>): Band<Id>[] {
  const bands: Band<Id>[] = [];
  for (const id of shown) {
    if (!isHalf(id)) { bands.push({ full: id }); continue; }
    let band = bands.at(-1);
    if (!band || "full" in band) bands.push(band = { left: [], right: [] });
    band[sides[id] ?? "left"].push(id);
  }
  return bands;
}

/** The section `id` changes places with when it moves up (-1) or down (1): a Half stays in its own column. */
export function neighbor<Id extends string>(shown: readonly Id[], isHalf: (id: Id) => boolean, sides: Sides<Id>, id: Id, by: -1 | 1): Id | undefined {
  const lane = shown.filter((other) => !isHalf(id) || !isHalf(other) || sides[other] === sides[id]);
  return lane[lane.indexOf(id) + by];
}

/** `order` with the sections on screen in the order of `shown`; hidden ones keep their places. */
export function reorder<Id>(order: readonly Id[], shown: readonly Id[]): Id[] {
  const next = [...shown];
  return order.map((id) => (shown.includes(id) ? next.shift()! : id));
}

/** `shown` with `id` taken out and put back at `index`. */
export function moveTo<Id>(shown: readonly Id[], id: Id, index: number): Id[] {
  const rest = shown.filter((other) => other !== id);
  rest.splice(index, 0, id);
  return rest;
}

export interface Box { left: number; top: number; right: number; bottom: number }

export interface Drop<Id> {
  /** The sections on screen, once it has moved. */
  shown: Id[];
  /** The column a Half lands in. */
  side: Side | null;
  /** The line that shows where. */
  mark: Box;
  /** Which band's column it lands in, when it is over one. */
  band: number | null;
  /** What a Full section would push below itself. */
  below: Id[];
}

export interface HomeBoxes<Id> {
  shown: readonly Id[];
  /** Null on a narrow screen, where everything is one stack. */
  bands: readonly Band<Id>[] | null;
  boxes: ReadonlyMap<Id, Box>;
  /** One for each of `bands`. */
  bandBoxes: readonly Box[];
  /** All of Home. */
  area: Box;
}

/** The space between two sections, on either side of the line. */
const HALF_GAP = 6;
const LINE = 4;
const line = (left: number, right: number, y: number): Box => ({ left, right, top: y - LINE / 2, bottom: y + LINE / 2 });

/** Where a section let go at `x`, `y` lands. */
export function dropAt<Id extends string>({ shown, bands, boxes, bandBoxes, area }: HomeBoxes<Id>, dragged: Id, { x, y }: { x: number; y: number }): Drop<Id> {
  const ids = shown.filter((id) => id !== dragged);
  const box = (id: Id) => boxes.get(id)!;
  const isAbove = (id: Id) => (box(id).top + box(id).bottom) / 2 < y;

  // Across the page: what is above the pointer stays above, the rest goes below.
  if (!bands || bands.some((band) => "full" in band && band.full === dragged)) {
    const above = ids.filter(isAbove), below = ids.filter((id) => !isAbove(id));
    const edge = Math.max(area.top - HALF_GAP, ...above.map((id) => box(id).bottom + HALF_GAP));
    return { shown: [...above, dragged, ...below], side: null, mark: line(area.left, area.right, edge), band: null, below: bands ? below : [] };
  }

  const middle = (area.left + area.right) / 2;
  const side: Side = x < middle ? "left" : "right";
  const [left, right] = side === "left" ? [area.left, middle - HALF_GAP] : [middle + HALF_GAP, area.right];
  const at = (index: number, edge: number, band: number | null): Drop<Id> =>
    ({ shown: moveTo(shown, dragged, index), side, mark: line(left, right, edge), band, below: [] });

  // Columns at the top of Home reach up past its edge, so aiming too high still lands first.
  const index = bands.findIndex((band, i) => !("full" in band) && (i === 0 || y >= bandBoxes[i].top - HALF_GAP) && y <= bandBoxes[i].bottom + HALF_GAP);
  const band = bands[index];
  if (!band || "full" in band) {
    // Over a Full section, above one at the top, or past the end.
    const fulls = bands.flatMap((each) => ("full" in each ? [each.full] : []));
    const over = fulls.filter(isAbove).at(-1);
    if (over && y < box(over).bottom + HALF_GAP) return at(ids.indexOf(over) + 1, box(over).bottom + HALF_GAP, null);
    const next = fulls.find((id) => !isAbove(id));
    return next ? at(ids.indexOf(next), box(next).top - HALF_GAP, null) : at(ids.length, area.bottom + HALF_GAP, null);
  }

  const lane = band[side].filter((id) => id !== dragged);
  const next = lane.find((id) => !isAbove(id)), last = lane.at(-1);
  const before = bands[index - 1];
  let slot = next ? ids.indexOf(next) : last ? ids.indexOf(last) + 1 : before && "full" in before ? ids.indexOf(before.full) + 1 : 0;
  // Let go where it already stands in its column, it keeps its place on a phone too.
  if (band[side].indexOf(dragged) === lane.filter(isAbove).length) slot = shown.indexOf(dragged);
  return at(slot, next ? box(next).top - HALF_GAP : last ? box(last).bottom + HALF_GAP : bandBoxes[index].top + LINE / 2, index);
}
