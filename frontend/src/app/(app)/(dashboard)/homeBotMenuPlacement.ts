/** Where Home's bot menu opens (TASK-1668), framework-free so it is unit-testable. */

export const HOME_BOT_MENU_WIDTH = 256;
export const HOME_BOT_MENU_GUTTER = 8;
const ANCHOR_GAP = 6;

export interface MenuAnchor { left: number; top: number; right: number; bottom: number; width: number }
export interface MenuViewport { width: number; height: number }

/**
 * Centered under the tile, flipped above when there is no room below, and
 * clamped inside the viewport on both axes (a narrow phone included).
 */
export function placeHomeBotMenu(
  anchor: MenuAnchor,
  menuHeight: number,
  viewport: MenuViewport,
): { left: number; top: number; width: number } {
  const g = HOME_BOT_MENU_GUTTER;
  const width = Math.min(HOME_BOT_MENU_WIDTH, viewport.width - g * 2);
  const centered = anchor.left + anchor.width / 2 - width / 2;
  const left = Math.max(g, Math.min(centered, viewport.width - width - g));
  const below = anchor.bottom + ANCHOR_GAP;
  const above = anchor.top - ANCHOR_GAP - menuHeight;
  const fitsBelow = below + menuHeight <= viewport.height - g;
  const top = fitsBelow || above < g ? below : above;
  return { left, top: Math.max(g, Math.min(top, viewport.height - menuHeight - g)), width };
}

/** The keyboard's context-menu request: the Menu key or Shift+F10. */
export function isContextMenuKey(event: { key: string; shiftKey: boolean }): boolean {
  return event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
}
