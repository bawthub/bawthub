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
  direction: "above" | "below" | "side",
  align: "left" | "center" | "right",
  offset: number,
  bounds?: { left: number; right: number },
) {
  const gutter = 8;
  if (direction === "side") return sidePosition(anchor, panel, viewport, offset, gutter);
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

/**
 * Beside the anchor on whichever side fits the panel (right first), top-aligned
 * and clamped to the screen. With no room at either side it opens above or
 * below the anchor's outer edge, in the taller space, and caps its height to
 * that space so it never covers the anchor.
 */
function sidePosition(
  anchor: AnchorRect,
  panel: { width: number; height: number },
  viewport: ViewportRect,
  offset: number,
  gutter: number,
) {
  const screenLeft = viewport.left + gutter;
  const screenRight = viewport.left + viewport.width - gutter;
  const screenTop = viewport.top + gutter;
  const screenBottom = viewport.top + viewport.height - gutter;
  const roomRight = screenRight - (anchor.right + offset);
  const roomLeft = anchor.left - offset - screenLeft;
  const fullHeight = Math.max(0, screenBottom - screenTop);
  const height = Math.min(panel.height, fullHeight);
  const sideTop = Math.max(screenTop, Math.min(anchor.top, screenBottom - height));
  if (roomRight >= panel.width) {
    return { left: anchor.right + offset, top: sideTop, maxWidth: roomRight, maxHeight: fullHeight };
  }
  if (roomLeft >= panel.width) {
    return { left: anchor.left - offset - panel.width, top: sideTop, maxWidth: roomLeft, maxHeight: fullHeight };
  }
  const maxWidth = Math.max(0, screenRight - screenLeft);
  const width = Math.min(panel.width, maxWidth);
  const left = Math.max(screenLeft, Math.min(anchor.left, screenRight - width));
  const roomBelow = Math.max(0, screenBottom - (anchor.bottom + offset));
  const roomAbove = Math.max(0, anchor.top - offset - screenTop);
  if (roomBelow >= Math.min(panel.height, roomAbove) || roomBelow >= panel.height) {
    return { left, top: anchor.bottom + offset, maxWidth, maxHeight: roomBelow };
  }
  const h = Math.min(panel.height, roomAbove);
  return { left, top: anchor.top - offset - h, maxWidth, maxHeight: roomAbove };
}
