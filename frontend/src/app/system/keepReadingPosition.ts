import { OPS_STRIP_OFFSET_VAR } from "./opsStrip";

const stripRoom = () => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue(OPS_STRIP_OFFSET_VAR)) || 0;

/**
 * Change the room pages leave for the ops strip without moving what someone is
 * reading (TASK-3752). At the top the page moves down with the strip; scrolled
 * further down, it scrolls by the same amount. The browser's own scroll
 * anchoring skips padding changes, and the position is read before the change
 * because a shorter page clamps it.
 */
export function keepReadingPosition(change: () => void): void {
  const scrolled = Array.from(document.querySelectorAll<HTMLElement>("[data-ops-page]"), (page) => page.closest<HTMLElement>(".app-scroll-container"))
    .filter((el): el is HTMLElement => !!el && el.scrollTop > 0)
    .map((el) => ({ el, top: el.scrollTop }));
  const before = stripRoom();
  change();
  const moved = stripRoom() - before;
  if (moved) for (const { el, top } of scrolled) el.scrollTop = top + moved;
}
