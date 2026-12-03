interface RailBounds {
  left: number;
  right: number;
}

/** Keep the banners in the menu bar's pane: with chat pinned the bar starts
 * mid-screen, and centring on the window would straddle the pinned chat. */
export function systemBannerLeftInset(nav: RailBounds | null): number {
  const edgeGap = 12;
  if (!nav || nav.left <= 0) return edgeGap;
  return Math.ceil(nav.left) + edgeGap;
}

/** Leave the global status banners inside the lane left of the floating bot rail. */
export function systemBannerRightInset(viewportWidth: number, rail: RailBounds | null, hidden: boolean): number {
  const edgeGap = 12;
  if (hidden || !rail || rail.right <= 0 || rail.left >= viewportWidth) return edgeGap;
  return Math.max(edgeGap, Math.ceil(viewportWidth - rail.left) + 8);
}
