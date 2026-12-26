/** True when a scroll should close an open bot card: the page itself scrolled,
 * or a scroller that holds the card's anchor (so the anchor moved). Scrolls
 * inside the card or in an unrelated pane (the chat transcript following a
 * live update) leave it open (TASK-3008). */
export function shouldDismissOnScroll(
  target: EventTarget | null,
  card: Node | null,
  anchor: Node | { x: number; y: number } | null,
): boolean {
  if (!target) return false;
  const node = target as Node;
  if (card && typeof node.nodeType === "number" && card.contains(node)) return false;
  if (node.nodeType === 9) return true; // document
  if (!anchor) return true;
  // An anchor element moved only if the scroller holds it.
  if ("nodeType" in anchor) return typeof node.contains === "function" && node.contains(anchor);
  // A bare anchor rect: the scroller covers where the anchor sits.
  const el = target as Partial<Element>;
  if (typeof el.getBoundingClientRect !== "function") return true;
  if (typeof document !== "undefined" && (el === document.documentElement || el === document.body)) return true;
  const rect = el.getBoundingClientRect!();
  return anchor.x >= rect.left && anchor.x <= rect.right && anchor.y >= rect.top && anchor.y <= rect.bottom;
}
