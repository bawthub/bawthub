/**
 * TASK-4540: every button answers the tap itself, before any work starts.
 *
 * Pressed: installPressFeedback() marks the control under the finger, mouse or
 * Enter/Space key; globals.css lights it up. One document-wide rule covers every
 * button, and doesn't rely on :active, which iPhone Safari often skips on a
 * quick tap.
 *
 * Working: a button that disables itself when pressed is dimmed until it is
 * enabled again. A handler with no disabled state of its own is wrapped in
 * busyClick(), which shows it as working and ignores more taps until it's done.
 */
import type { MouseEvent as ReactMouseEvent } from "react";

export const PRESSED_ATTRIBUTE = "data-pressed";
export const LOCKED_ATTRIBUTE = "data-press-locked";
export const WORKING_ATTRIBUTE = "data-working";
/** A quick tap still shows for this long. */
export const MIN_PRESS_MS = 140;
const MOVE_CANCEL_PX = 10;

const PRESSABLE = "button, a[href], summary, input[type=button], input[type=submit], input[type=reset], "
  + ["button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "radio", "checkbox", "switch", "tab"]
    .map((role) => `[role=${role}]`).join(", ");

function pressableOf(target: EventTarget | null): Element | null {
  const element = (target as Element | null)?.closest?.(PRESSABLE) ?? null;
  return element?.matches(":disabled, [aria-disabled=true]") ? null : element;
}

/** Install on a document (the page, or a Document PiP window's). Returns the uninstall. */
export function installPressFeedback(doc: Document): () => void {
  let pressed: { element: Element; x: number; y: number } | null = null;
  const view = doc.defaultView!;
  type Press = { frame: number; shownAt?: number; released?: boolean; timer?: ReturnType<typeof setTimeout> };
  const presses = new Map<Element, Press>();

  const clear = (element: Element) => {
    const current = presses.get(element);
    if (current) {
      view.cancelAnimationFrame(current.frame);
      clearTimeout(current.timer);
      presses.delete(element);
    }
    element.removeAttribute(PRESSED_ATTRIBUTE);
  };
  // The minimum counts from the first frame that shows the press, so a quick
  // tap on a page too busy to draw isn't over before it was ever seen.
  const expire = (element: Element, current: Press) => {
    if (!current.released || current.shownAt === undefined) return;
    current.timer = setTimeout(() => clear(element), Math.max(0, MIN_PRESS_MS - (performance.now() - current.shownAt)));
  };
  const press = (element: Element) => {
    clear(element);
    element.setAttribute(PRESSED_ATTRIBUTE, "");
    const current: Press = {
      frame: view.requestAnimationFrame(() => {
        current.shownAt = performance.now();
        expire(element, current);
      }),
    };
    presses.set(element, current);
  };
  const release = (element: Element) => {
    const current = presses.get(element);
    if (!current || current.released) return;
    current.released = true;
    expire(element, current);
  };

  const cancel = () => {
    if (pressed) clear(pressed.element);
    pressed = null;
  };
  const onPointerDown = (event: PointerEvent) => {
    cancel();
    if (event.button !== 0 || event.isPrimary === false) return;
    const element = pressableOf(event.target);
    if (!element) return;
    press(element);
    pressed = { element, x: event.clientX, y: event.clientY };
  };
  const onPointerMove = (event: PointerEvent) => {
    // A scroll, swipe or drag isn't a press.
    if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > MOVE_CANCEL_PX) cancel();
  };
  const onPointerUp = () => {
    if (pressed) release(pressed.element);
    pressed = null;
  };

  // Buttons that have been clicked, watched for locking themselves.
  const locks = new MutationObserver((records) => {
    for (const { target } of records) {
      (target as Element).toggleAttribute(LOCKED_ATTRIBUTE, (target as Element).matches(":disabled"));
    }
  });
  const onClick = (event: MouseEvent) => {
    const element = pressableOf(event.target);
    if (!element) return;
    // Enter and Space click with detail 0 and no pointer.
    if (event.isTrusted && event.detail === 0 && !element.hasAttribute(PRESSED_ATTRIBUTE)) {
      press(element);
      release(element);
    }
    if (element.tagName === "BUTTON") locks.observe(element, { attributes: true, attributeFilter: ["disabled"] });
  };

  // iPhone Safari applies existing :active styles only when touches are listened for.
  const onTouchStart = () => {};

  // Capture: a control that stops propagation must not hide the press.
  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
  doc.addEventListener("pointerup", onPointerUp, true);
  doc.addEventListener("pointercancel", cancel, true);
  doc.addEventListener("dragstart", cancel, true);
  doc.addEventListener("click", onClick, true);
  doc.addEventListener("touchstart", onTouchStart, { passive: true });
  return () => {
    cancel();
    for (const element of [...presses.keys()]) clear(element);
    locks.disconnect();
    doc.removeEventListener("pointerdown", onPointerDown, true);
    doc.removeEventListener("pointermove", onPointerMove, true);
    doc.removeEventListener("pointerup", onPointerUp, true);
    doc.removeEventListener("pointercancel", cancel, true);
    doc.removeEventListener("dragstart", cancel, true);
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("touchstart", onTouchStart);
  };
}

/**
 * For slow work: `onClick={(event) => busyClick(event, () => save())}`. Return
 * the promise; until it settles the button shows as working and more taps do
 * nothing. Kept on the element, so it survives re-renders.
 */
export function busyClick(event: ReactMouseEvent, start: () => unknown): void {
  const element = event.currentTarget;
  if (element.hasAttribute(WORKING_ATTRIBUTE)) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  const work = start();
  if (typeof (work as Promise<unknown> | undefined)?.then !== "function") return;
  element.setAttribute(WORKING_ATTRIBUTE, "");
  // finally, not catch: a failure nobody handled is still reported.
  void Promise.resolve(work).finally(() => element.removeAttribute(WORKING_ATTRIBUTE));
}
