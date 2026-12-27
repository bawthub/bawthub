/**
 * Android hides the keyboard with Back but leaves the text field focused, and
 * then brings the keyboard back on the next tap anywhere that keeps that focus:
 * tapping a menu opened it with the keyboard over it. So once the keyboard is
 * really gone, the field lets go of the focus, as iOS does by itself.
 */
import { isEditableElement } from "./visibleViewport";

/** Shorter than any keyboard, taller than a browser's address bar. */
const KEYBOARD_MIN_PX = 100;
/** Switching keyboards can hide it for a moment. */
export const KEYBOARD_GONE_MS = 400;
/** Folding, turning or reopening the app hides it for up to three seconds (measured), then brings it back. */
export const SETTLE_MS = 5000;

export function installKeyboardFocusRelease(): () => void {
  const vv = window.visualViewport;
  if (!vv || !/Android/.test(navigator.userAgent)) return () => {};

  // Heights seen at this width. A fold or a turn starts over.
  let width = window.innerWidth;
  let shortest = vv.height;
  let tallest = vv.height;
  let resettledAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const release = () => {
    shortest = tallest;
    // Another window took the keyboard: it comes back with the page.
    if (!document.hasFocus()) return;
    const field = document.activeElement;
    if (isEditableElement(field)) (field as HTMLElement).blur();
  };
  const onResize = () => {
    clearTimeout(timer);
    const height = vv.height * vv.scale; // pinch zoom is not a keyboard
    if (window.innerWidth !== width) {
      width = window.innerWidth;
      tallest = height;
      resettledAt = Date.now() + SETTLE_MS;
    }
    tallest = Math.max(tallest, height);
    if (Date.now() < resettledAt) {
      shortest = height;
      return;
    }
    shortest = Math.min(shortest, height);
    // Back at full height, not at that of a small dictation bar.
    if (height - shortest > KEYBOARD_MIN_PX && height > tallest - 1) timer = setTimeout(release, KEYBOARD_GONE_MS);
  };
  // Coming back to the app shows the page first and the keyboard a second later.
  const onVisibility = () => {
    clearTimeout(timer);
    resettledAt = Date.now() + SETTLE_MS;
  };
  // Tapping a field, the same one or another, brings the keyboard back a moment later.
  const onField = (event: Event) => {
    if (isEditableElement(event.target as Element | null)) clearTimeout(timer);
  };
  vv.addEventListener("resize", onResize);
  document.addEventListener("visibilitychange", onVisibility);
  document.addEventListener("focusin", onField);
  document.addEventListener("pointerdown", onField, true);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("pointerdown", onField, true);
    document.removeEventListener("focusin", onField);
    document.removeEventListener("visibilitychange", onVisibility);
    vv.removeEventListener("resize", onResize);
  };
}
