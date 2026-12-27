import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { HEADER_CONTROLS_ATTR } from "./notificationPlacement";

const CONTROL = "a, button, input, select, textarea, summary, label, [role='button'], [role='link'], [role='menuitem']";
/** Taller than this it's a card or a list row, not a button to keep whole. */
const MAX_CONTROL_HEIGHT = 72;

/**
 * Where the notice row sits so it never covers the control under the mouse
 * (TASK-4111): null at the top of the screen, or a top in px just below that
 * control. Hovering a menu link, a toolbar button or anything else the resting
 * row would cover moves it down.
 *
 * It depends on where the pointer is and where the row would rest, never on
 * whether the row is hovered: moving the row away ends its own hover, which
 * sent it straight back under a still pointer, over and over. The one use of
 * the row itself is a pointer that has followed it down onto a pill, which
 * keeps it there to be pressed.
 *
 * A notice with its own button (Undo) is the one the mouse comes for, so it
 * stays put when the pointer moves up onto it from the page (TASK-4161). One
 * that arrives under a still pointer moves away like the rest. On the way up
 * the pointer may cross a page button the row only clips: with most of it
 * showing it can be pressed as it is, so the row stays put (TASK-4314).
 *
 * A finger never rests anywhere, so on touch the row instead stays below any
 * fixed page control its pills would land on. The app's own menu is the
 * exception: there the pills sit on it, and swipe away.
 */
export function useRowClearOfPointer(rowRef: RefObject<HTMLElement | null>, active: boolean): number | null {
  const [top, setTop] = useState<number | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const lastTop = useRef(0);
  const touch = useRef(false);

  // The pointer came up onto a resting notice to press its button.
  const reaching = useRef(false);

  const place = useRef<(moved?: boolean) => void>(() => {});

  // Every render, before paint: pills arrive, change and leave under a still
  // pointer, and one that arrives over a button is never drawn on it.
  useLayoutEffect(() => {
    place.current = (moved = false) => {
      const row = rowRef.current;
      if (!active || !row) { reaching.current = false; setTop(null); return; }
      const at = pointer.current;
      const restBottom = restTop() + row.offsetHeight;
      let clear: number | null = null;
      const near = !!at && at.y < restBottom + MAX_CONTROL_HEIGHT * 2;
      const stack = near ? document.elementsFromPoint(at.x, at.y) : [];
      const under = stack.find((el) => !row.contains(el))?.closest(CONTROL)?.getBoundingClientRect();
      const control = under && under.height <= MAX_CONTROL_HEIGHT ? under : null;
      const clipped = control && control.top < restBottom && (control.top + control.bottom) / 2 >= restBottom;
      const reach = clipped ? control.bottom : restBottom;
      reaching.current = !!at && (reaching.current || (moved && top === null)) && onActionPill(row, at, reach);
      if (reaching.current) { setTop(null); return; }
      if (!at && (touch.current || window.matchMedia("(hover: none)").matches)) {
        clear = belowPageControls(row, restTop() + row.offsetHeight / 2);
      } else if (near) {
        if (at.y < restBottom || (control && control.top < restBottom - 1)) {
          clear = Math.max(restBottom, control?.bottom ?? 0);
        } else if (stack[0] && row.contains(stack[0])) {
          clear = lastTop.current; // below where it rests, so it's a pill that moved down
        }
      }
      // While it is down it only ever moves further down, so crossing a toolbar
      // with gaps between its buttons doesn't jiggle it.
      const next = clear === null ? null : Math.max(top ?? 0, clear);
      if (next !== null) lastTop.current = next;
      setTop(next);
    };
    place.current();
  });

  useEffect(() => {
    const moved = (event: PointerEvent) => {
      touch.current = event.pointerType === "touch";
      pointer.current = touch.current ? null : { x: event.clientX, y: event.clientY };
      place.current(true);
    };
    const left = () => { pointer.current = null; place.current(); };
    // A press can open a page with its own toolbar under pills already showing.
    let opened = 0;
    const pressed = () => { window.clearTimeout(opened); opened = window.setTimeout(() => place.current(), 300); };
    const root = document.documentElement;
    document.addEventListener("click", pressed, true);
    document.addEventListener("pointermove", moved, { passive: true });
    // Going into a frame (an HTML mockup) sends the page this and no move.
    document.addEventListener("pointerover", moved, { passive: true });
    root.addEventListener("pointerleave", left);
    return () => {
      window.clearTimeout(opened);
      document.removeEventListener("click", pressed, true);
      document.removeEventListener("pointermove", moved);
      document.removeEventListener("pointerover", moved);
      root.removeEventListener("pointerleave", left);
    };
  }, []);

  return active ? top : null;
}

/** Over a notice with its own button, or straight below it, down to `bottom`. */
function onActionPill(row: HTMLElement, at: { x: number; y: number }, bottom: number): boolean {
  return [...row.querySelectorAll("li[data-has-action]")].some((pill) => {
    const box = pill.getBoundingClientRect();
    return at.x >= box.left && at.x < box.right && at.y >= box.top && at.y < Math.max(box.bottom, bottom);
  });
}

/** The resting row's top: the screen edge, or below the ops strip where there's no menu bar. */
function restTop(): number {
  const root = getComputedStyle(document.documentElement);
  return root.getPropertyValue("--app-nav-height") ? 0 : parseFloat(root.getPropertyValue("--ops-strip-offset")) || 0;
}

/** Bottom of the lowest page control the pills would cover at rest, or null when they cover none. */
function belowPageControls(row: HTMLElement, y: number): number | null {
  let bottom: number | null = null;
  for (const pill of row.querySelectorAll("li")) {
    const box = pill.getBoundingClientRect();
    for (let x = box.left + 2; x < box.right; x += 16) {
      const control = document.elementsFromPoint(x, y).find((el) => !row.contains(el))?.closest(CONTROL);
      if (!control || control.closest(`[data-app-primary-nav], [${HEADER_CONTROLS_ATTR}]`) || scrollsAway(control)) continue;
      const under = control.getBoundingClientRect();
      if (under.height <= MAX_CONTROL_HEIGHT) bottom = Math.max(bottom ?? 0, under.bottom);
    }
  }
  return bottom;
}

/** In a scrolling list a control only passes under the row; following it would make the row jump. */
function scrollsAway(el: Element): boolean {
  for (let at = el.parentElement; at && at !== document.body; at = at.parentElement) {
    if (at.scrollHeight > at.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(at).overflowY)) return true;
  }
  return false;
}
