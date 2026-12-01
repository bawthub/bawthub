interface AnchorRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface ViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Use the measured panel, not the trigger width, and retain an 8px screen gutter.
 * `bounds` optionally keeps the panel horizontally inside a container (e.g. the
 * whole banner a small trigger sits in); the screen gutter still wins.
 */
export function anchoredPopoverPosition(
  anchor: AnchorRect,
  panel: { width: number; height: number },
  viewport: ViewportRect,
  direction: "above" | "below",
  align: "left" | "center" | "right",
  offset: number,
  bounds?: { left: number; right: number },
) {
  const gutter = 8;
  const screenLeft = viewport.left + gutter;
  const screenRight = viewport.left + viewport.width - gutter;
  const boundsLeft = Math.max(screenLeft, bounds?.left ?? screenLeft);
  const boundsRight = Math.min(screenRight, bounds?.right ?? screenRight);
  const leftEdge = boundsRight > boundsLeft ? boundsLeft : screenLeft;
  const rightEdge = boundsRight > boundsLeft ? boundsRight : screenRight;
  const maxWidth = Math.max(0, rightEdge - leftEdge);
  const maxHeight = Math.max(0, viewport.height - gutter * 2);
  const width = Math.min(panel.width, maxWidth);
  const height = Math.min(panel.height, maxHeight);
  const desiredLeft =
    align === "right" ? anchor.right - width
    : align === "center" ? (anchor.left + anchor.right - width) / 2
    : anchor.left;
  const desiredTop = direction === "above" ? anchor.top - offset - height : anchor.bottom + offset;
  return {
    left: Math.max(leftEdge, Math.min(desiredLeft, rightEdge - width)),
    top: Math.max(viewport.top + gutter, Math.min(desiredTop, viewport.top + viewport.height - gutter - height)),
    maxWidth,
    maxHeight,
  };
}
