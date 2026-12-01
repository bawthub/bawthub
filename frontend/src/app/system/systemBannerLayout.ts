interface RailBounds {
  left: number;
  right: number;
}

/** Leave the global status banners inside the lane left of the floating bot rail. */
export function systemBannerRightInset(viewportWidth: number, rail: RailBounds | null, hidden: boolean): number {
  const edgeGap = 12;
  if (hidden || !rail || rail.right <= 0 || rail.left >= viewportWidth) return edgeGap;
  return Math.max(edgeGap, Math.ceil(viewportWidth - rail.left) + 8);
}
