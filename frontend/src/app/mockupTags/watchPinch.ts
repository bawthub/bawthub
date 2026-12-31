/**
 * Two fingers on a Playground page, or on a mockup's screen inside one, for the
 * page's zoom (TASK-5027). Sent into each document as source text, so it must
 * stay self-contained: no imports, nothing from this module's scope.
 */

/** `x`, `y`: between the fingers when they landed. The rest is since then. */
export type Pinch = { phase: "start" | "move" | "end"; x: number; y: number; dx: number; dy: number; ratio: number };

/** Tells of two fingers on this document. A mockup's screen is moved by its own pinch, so what they do is measured on the glass. */
export function watchPinch(send: (pinch: Pinch) => void) {
  let from: { x: number; y: number; sx: number; sy: number; apart: number } | null = null;
  let last: Pinch | null = null;
  const read = ({ touches: [a, b] }: TouchEvent) => ({
    x: (a!.clientX + b!.clientX) / 2, y: (a!.clientY + b!.clientY) / 2,
    sx: (a!.screenX + b!.screenX) / 2, sy: (a!.screenY + b!.screenY) / 2,
    apart: Math.hypot(a!.screenX - b!.screenX, a!.screenY - b!.screenY),
  });
  const end = () => {
    if (last) send({ ...last, phase: "end" });
    from = last = null;
  };
  /** A map or a drawing that handles its own fingers. */
  const theirs = (event: TouchEvent) => {
    if (event.defaultPrevented) return true;
    for (let el = event.target instanceof Element ? event.target : null; el; el = el.parentElement) if (getComputedStyle(el).touchAction === "none") return true;
    return false;
  };
  window.addEventListener("touchstart", (event) => {
    end();
    if (event.touches.length !== 2 || theirs(event)) return;
    from = read(event);
    if (from.apart < 1) { from = null; return; }
    last = { phase: "start", x: from.x, y: from.y, dx: 0, dy: 0, ratio: 1 };
    send(last);
  }, { passive: true });
  window.addEventListener("touchmove", (event) => {
    if (!from || !last || event.touches.length !== 2) return;
    if (event.defaultPrevented) { end(); return; }
    if (event.cancelable) event.preventDefault();
    const now = read(event);
    last = { ...last, phase: "move", dx: now.sx - from.sx, dy: now.sy - from.sy, ratio: now.apart / from.apart };
    send(last);
  }, { passive: false });
  window.addEventListener("touchend", end, { passive: true });
  window.addEventListener("touchcancel", end, { passive: true });
}
