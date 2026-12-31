/**
 * TASK-3892: a tap meant for the screen must never end a call. iPhones hand a
 * tap that lands near a small button to that button, so a click alone doesn't
 * prove the finger was on End. The press has to have started on the button
 * itself, and not in the moment after it appeared under the finger.
 */
import { useCallback, useEffect, useRef } from "react";

const PRESS_FRESH_MS = 2000;
export const APPEARED_MS = 400;

export interface EndPress { at: number; x: number; y: number; target: EventTarget | null }
/**
 * End takes taps this far past its edge, above and below (TASK-4539), and further
 * to its right, where only the screen's edge is: a thumb landed 9 px out there
 * (TASK-4543). `END_REACH` draws both.
 */
const REACH = 6;
const REACH_RIGHT = 12;
export const END_REACH = "relative before:absolute before:-inset-y-1.5 before:-right-3 before:left-0 before:content-['']";

interface Box { left: number; top: number; right: number; bottom: number }

/** Why this click probably wasn't meant for End, or null. */
export function endTapBlockedBy(
  { press, box, onButton, shownAt, now, detail }: { press: EndPress | null; box: Box; onButton: boolean; shownAt: number; now: number; detail: number },
): "press-elsewhere" | "just-appeared" | null {
  // The keyboard and screen readers click without a press.
  if (detail === 0 || !press || now - press.at > PRESS_FRESH_MS) return null;
  const inside = press.x >= box.left && press.x <= box.right + REACH_RIGHT && press.y >= box.top - REACH && press.y <= box.bottom + REACH;
  if (!onButton || !inside) return "press-elsewhere";
  return press.at - shownAt < APPEARED_MS ? "just-appeared" : null;
}

/** Checks a click on an End button; `note` says where the press was, for the call log. */
export function useEndTapGuard<T extends HTMLElement>(live: boolean) {
  const ref = useRef<T>(null);
  const press = useRef<EndPress | null>(null);
  const shownAt = useRef(0);
  useEffect(() => { if (live) shownAt.current = performance.now(); }, [live]);
  useEffect(() => {
    // The capsule can sit in the pop-out window, so use its own document.
    const doc = ref.current?.ownerDocument;
    if (!doc) return;
    const onDown = (e: PointerEvent) => { press.current = { at: performance.now(), x: e.clientX, y: e.clientY, target: e.target }; };
    doc.addEventListener("pointerdown", onDown, true);
    return () => doc.removeEventListener("pointerdown", onDown, true);
  }, []);
  const check = useCallback((detail: number) => {
    const el = ref.current, p = press.current;
    if (!el) return { blocked: null, note: {} };
    const box = el.getBoundingClientRect();
    const now = performance.now();
    const blocked = endTapBlockedBy({ press: p, box, onButton: !!p?.target && el.contains(p.target as Node), shownAt: shownAt.current, now, detail });
    const note = {
      detail,
      shownMs: Math.round(now - shownAt.current),
      // Offset of the press from the button's centre.
      ...(p && { pressMs: Math.round(now - p.at), dx: Math.round(p.x - (box.left + box.right) / 2), dy: Math.round(p.y - (box.top + box.bottom) / 2) }),
    };
    return { blocked, note };
  }, []);
  return { ref, check };
}
