export interface DragPoint {
  x: number;
  y: number;
}

export interface DragRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface WindowGeometry extends DragPoint {
  width: number;
  height: number;
}

export type ResizeDirection = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";

function clamp(value: number, minimum: number, maximum: number): number {
  if (minimum > maximum) return minimum;
  return Math.min(maximum, Math.max(minimum, value));
}

/**
 * Resolve a dragged offset while keeping the surface inside its pane bounds.
 * The supplied surface rect already includes startOffset.
 */
export function clampDraggedOffset(
  startOffset: DragPoint,
  delta: DragPoint,
  surface: DragRect,
  bounds: DragRect,
): DragPoint {
  const minimumX = startOffset.x + bounds.left - surface.left;
  const maximumX = startOffset.x + bounds.right - surface.right;
  const minimumY = startOffset.y + bounds.top - surface.top;
  const maximumY = startOffset.y + bounds.bottom - surface.bottom;

  return {
    x: clamp(startOffset.x + delta.x, minimumX, maximumX),
    y: clamp(startOffset.y + delta.y, minimumY, maximumY),
  };
}

/** Resize a viewport window from any edge or corner without moving the opposite edge. */
export function clampWindowGeometry(
  geometry: WindowGeometry,
  bounds: DragRect,
  minimum: { width: number; height: number },
): WindowGeometry {
  const availableWidth = bounds.right - bounds.left;
  const availableHeight = bounds.bottom - bounds.top;
  const width = clamp(geometry.width, Math.min(minimum.width, availableWidth), availableWidth);
  const height = clamp(geometry.height, Math.min(minimum.height, availableHeight), availableHeight);
  return {
    x: clamp(geometry.x, bounds.left, bounds.right - width),
    y: clamp(geometry.y, bounds.top, bounds.bottom - height),
    width,
    height,
  };
}

export function resizeWindowGeometry(
  start: WindowGeometry,
  direction: ResizeDirection,
  delta: DragPoint,
  bounds: DragRect,
  minimum: { width: number; height: number },
): WindowGeometry {
  const startRight = start.x + start.width;
  const startBottom = start.y + start.height;
  const movesLeft = direction.includes("w");
  const movesRight = direction.includes("e");
  const movesTop = direction.includes("n");
  const movesBottom = direction.includes("s");

  let left = movesLeft
    ? clamp(start.x + delta.x, bounds.left, startRight - minimum.width)
    : start.x;
  let right = movesRight
    ? clamp(startRight + delta.x, start.x + minimum.width, bounds.right)
    : startRight;
  let top = movesTop
    ? clamp(start.y + delta.y, bounds.top, startBottom - minimum.height)
    : start.y;
  let bottom = movesBottom
    ? clamp(startBottom + delta.y, start.y + minimum.height, bounds.bottom)
    : startBottom;

  left = clamp(left, bounds.left, bounds.right - minimum.width);
  right = clamp(right, left + minimum.width, bounds.right);
  top = clamp(top, bounds.top, bounds.bottom - minimum.height);
  bottom = clamp(bottom, top + minimum.height, bounds.bottom);

  return { x: left, y: top, width: right - left, height: bottom - top };
}
