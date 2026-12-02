// Chrome on Android drops a tap when another finger is already on the glass
// (or lands during it): its gesture detector cancels taps on a second
// pointer. On large phones and unfolded foldables the hand holding the device
// often rests a thumb or palm on the screen, so ordinary taps go missing.
// This re-delivers such a tap as a click when the browser didn't send one.
//
// Limits keep it from inventing clicks: touch only, short and stationary,
// not within the screen-edge strip where grip contacts land, not on canvases
// (they run their own multi-touch gestures), at most one rescue per
// multi-touch contact, and never when a native click already arrived.

export const TAP_MAX_MS = 450;
export const TAP_SLOP_PX = 12;
export const EDGE_PX = 16;
export const CLICK_WAIT_MS = 80;

type Contact = { x: number; y: number; downAt: number; moved: boolean };

const TEXT_ENTRY = "input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable]:not([contenteditable=false])";

export function installMultiTouchTapRescue(win: Window = window): () => void {
  const doc = win.document;
  const contacts = new Map<number, Contact>();
  // Set when a second contact joins; cleared when every finger has lifted.
  let multi = false;
  let rescued = false;
  let lastNativeClickAt = Number.NEGATIVE_INFINITY;
  // A control that acts in touchend and calls preventDefault cancels the
  // native click on purpose; it already handled the tap.
  let lastHandledTouchEndAt = Number.NEGATIVE_INFINITY;
  const timers = new Set<number>();

  const onDown = (event: PointerEvent) => {
    if (event.pointerType !== "touch") return;
    if (contacts.size === 0) {
      multi = false;
      rescued = false;
    } else {
      multi = true;
    }
    contacts.set(event.pointerId, { x: event.clientX, y: event.clientY, downAt: event.timeStamp, moved: false });
  };

  const onMove = (event: PointerEvent) => {
    const contact = contacts.get(event.pointerId);
    if (contact && !contact.moved && Math.hypot(event.clientX - contact.x, event.clientY - contact.y) > TAP_SLOP_PX) {
      contact.moved = true;
    }
  };

  const onCancel = (event: PointerEvent) => {
    contacts.delete(event.pointerId);
  };

  const onUp = (event: PointerEvent) => {
    const contact = contacts.get(event.pointerId);
    contacts.delete(event.pointerId);
    if (!contact || !multi || rescued || contact.moved) return;
    if (event.timeStamp - contact.downAt > TAP_MAX_MS) return;
    const { clientX: x, clientY: y } = event;
    if (x < EDGE_PX || x > win.innerWidth - EDGE_PX) return;
    rescued = true;
    const upAt = event.timeStamp;
    const timer = win.setTimeout(() => {
      timers.delete(timer);
      if (lastNativeClickAt >= upAt || lastHandledTouchEndAt >= upAt) return;
      deliverClick(doc, win, x, y);
    }, CLICK_WAIT_MS);
    timers.add(timer);
  };

  const onClick = (event: MouseEvent) => {
    if (event.isTrusted) lastNativeClickAt = event.timeStamp;
  };

  // Bubble phase on window runs after the app's own touchend handlers.
  const onTouchEnd = (event: TouchEvent) => {
    if (event.defaultPrevented) lastHandledTouchEndAt = event.timeStamp;
  };

  const opts = { capture: true, passive: true } as const;
  const bubble = { passive: true } as const;
  win.addEventListener("pointerdown", onDown, opts);
  win.addEventListener("pointermove", onMove, opts);
  win.addEventListener("pointerup", onUp, opts);
  win.addEventListener("pointercancel", onCancel, opts);
  win.addEventListener("click", onClick, opts);
  win.addEventListener("touchend", onTouchEnd, bubble);
  return () => {
    win.removeEventListener("pointerdown", onDown, opts);
    win.removeEventListener("pointermove", onMove, opts);
    win.removeEventListener("pointerup", onUp, opts);
    win.removeEventListener("pointercancel", onCancel, opts);
    win.removeEventListener("click", onClick, opts);
    win.removeEventListener("touchend", onTouchEnd);
    for (const timer of timers) win.clearTimeout(timer);
    timers.clear();
  };
}

function deliverClick(doc: Document, win: Window, x: number, y: number): void {
  const target = doc.elementFromPoint(x, y);
  if (!target || target.closest("canvas")) return;
  (target.closest(TEXT_ENTRY) as HTMLElement | null)?.focus?.();
  const Click = (win as Window & typeof globalThis).MouseEvent;
  target.dispatchEvent(
    new Click("click", { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, detail: 1, view: win }),
  );
}
