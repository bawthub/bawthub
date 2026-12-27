/**
 * Did the mouse move onto something, or did the page change under it? A browser
 * sends the same enter event when a notice or popup closes above a still mouse,
 * and nobody asked for whatever it was covering (TASK-4336).
 */
let last: { x: number; y: number } | null = null;

if (typeof document !== "undefined") {
  const seen = (event: PointerEvent) => { last = { x: event.clientX, y: event.clientY }; };
  document.addEventListener("pointermove", seen, { capture: true, passive: true });
  document.addEventListener("pointerdown", seen, { capture: true, passive: true });
}

/**
 * For an enter event, which comes before the move that caused it: was the mouse
 * outside until now? Its position isn't enough: a busy browser sends a still
 * mouse's enter with its next move.
 */
export function mouseCameHere({ currentTarget }: { currentTarget: Element }): boolean {
  if (!last) return true;
  const box = currentTarget.getBoundingClientRect();
  return last.x < box.left || last.x >= box.right || last.y < box.top || last.y >= box.bottom;
}
