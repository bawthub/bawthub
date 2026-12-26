/**
 * Place a floating panel beside the element it came from (TASK-1540).
 *
 * The bot bar's action card and Quick reply open from the right-edge rail, and
 * also from Home tiles, task-card badges and the board's fleet strip. Placing
 * them always to the anchor's left was right only for the rail: from a card at
 * the left edge the panel clamped back over the card that opened it. This
 * tries the preferred side, then the other side, then below, then above, and
 * takes the first that fits without covering the anchor. When none fits it
 * falls back to the preferred side, clamped on screen, which is exactly the
 * old rail placement.
 */

export interface PlacementAnchor {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type PlacementSide = "left" | "right" | "below" | "above";

export interface Placement {
  left: number;
  top: number;
  /** Transform origin, relative to the panel: the point nearest the anchor. */
  originX: number;
  originY: number;
  side: PlacementSide;
}

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);

/** Keeps the origin off the panel's rounded corners (the Quick reply arrow sits there). */
const ORIGIN_INSET = 18;

export function placeBesideAnchor(
  anchor: PlacementAnchor,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  opts: { gap?: number; margin?: number; prefer?: "left" | "right" } = {},
): Placement {
  const { gap = 14, margin = 12, prefer = "left" } = opts;
  const { width: w, height: h } = size;
  const right = anchor.left + anchor.width;
  const bottom = anchor.top + anchor.height;
  const centerX = anchor.left + anchor.width / 2;
  const centerY = anchor.top + anchor.height / 2;
  const maxLeft = viewport.width - w - margin;
  const maxTop = Math.max(margin, viewport.height - h - margin);
  const inset = Math.min(ORIGIN_INSET, h / 2, w / 2);

  const beside = (side: "left" | "right"): Placement => {
    const top = clamp(centerY - h / 2, margin, maxTop);
    return {
      side,
      left: clamp(side === "left" ? anchor.left - gap - w : right + gap, margin, maxLeft),
      top,
      originX: side === "left" ? w + gap : -gap,
      originY: clamp(centerY - top, inset, h - inset),
    };
  };
  const stacked = (side: "below" | "above"): Placement => {
    const left = clamp(anchor.left, margin, maxLeft);
    return {
      side,
      left,
      top: side === "below" ? bottom + gap : anchor.top - gap - h,
      originX: clamp(centerX - left, inset, w - inset),
      originY: side === "below" ? -gap : h + gap,
    };
  };

  const fits: Record<PlacementSide, boolean> = {
    left: anchor.left - gap - w >= margin,
    right: right + gap + w <= viewport.width - margin,
    below: bottom + gap + h <= viewport.height - margin,
    above: anchor.top - gap - h >= margin,
  };
  const order: PlacementSide[] = prefer === "left" ? ["left", "right", "below", "above"] : ["right", "left", "below", "above"];
  const side = order.find((s) => fits[s]);
  if (!side) return beside(prefer);
  return side === "left" || side === "right" ? beside(side) : stacked(side);
}
