/**
 * What a click on a top-bar section pill that has pages does (TASK-2319):
 * - touch/pen tap: toggle the pages panel, no navigation;
 * - the click after a touch hold: drop it (the hold already went to the shortcut);
 * - mouse or keyboard: follow the link (it points at the section's shortcut).
 */
export type SectionPillClick = "toggle" | "drop" | "follow";

export function sectionPillClick({ pointerType, holdFired }: { pointerType: string | null; holdFired: boolean }): SectionPillClick {
  if (holdFired) return "drop";
  return pointerType === "touch" || pointerType === "pen" ? "toggle" : "follow";
}

/**
 * The pill link an event on the section wrapper came from, or null. React sends
 * events from the portaled pages panel through the wrapper too, so DOM
 * containment, not `closest("a")` alone, decides it is the pill.
 */
export function pillLinkFor(wrapper: Pick<Node, "contains"> | null, target: EventTarget | null): Element | null {
  const element = target as Element | null;
  if (!wrapper || !element || typeof element.closest !== "function" || !wrapper.contains(element)) return null;
  return element.closest("a");
}

/**
 * Tab inside a page's submenu (portaled, so the browser's order can't be trusted at its edges):
 * Shift+Tab off the first row goes "back" to the page row; Tab off the last row goes "forward"
 * to whatever follows that page row; anything else "stay"s with native Tab between rows.
 */
export function submenuTabStep(index: number, count: number, backwards: boolean): "back" | "forward" | "stay" {
  if (backwards) return index <= 0 ? "back" : "stay";
  return index < 0 || index >= count - 1 ? "forward" : "stay";
}
