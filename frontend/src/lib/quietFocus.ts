/**
 * TASK-3925: no focus ring on a button after a mouse or touch click.
 *
 * Popups and menus give focus back to the button that opened them. When the
 * last input was a key (Esc, or typing in the popup), browsers count that
 * scripted focus as keyboard focus and draw the :focus-visible ring on a
 * button the user only ever clicked. `focus({ focusVisible: false })` isn't
 * honored by every engine, so this marks the element instead and globals.css
 * hides the ring on marked elements. One document-wide rule covers every popup,
 * however it returns focus, and focus itself still goes to the button.
 *
 * Activated by pointer: quiet until the user reaches it with a navigation key
 * or presses Enter or Space on it. Activated by keyboard: untouched.
 */
export const QUIET_FOCUS_ATTRIBUTE = "data-quiet-focus";

const FOCUSABLE = "a[href], button, summary, [tabindex]";
/** Keys that move focus; focus arriving on one of these is keyboard focus. */
const NAVIGATION_KEYS = new Set(["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);

function focusableOf(target: EventTarget | null): Element | null {
  const element = (target as Element | null)?.closest?.(FOCUSABLE) ?? null;
  // Text fields show their ring on a click by design.
  return element?.matches("input, textarea, select, [contenteditable]") ? null : element;
}

/** Install on a document (the page, or a Document PiP window's). Returns the uninstall. */
export function installQuietFocus(doc: Document): () => void {
  const clicked = new WeakSet<Element>();
  let navigating = false;

  const onPointerDown = () => { navigating = false; };
  const onKeyDown = (event: KeyboardEvent) => {
    navigating = NAVIGATION_KEYS.has(event.key);
    // Esc or a shortcut with the button still focused doesn't bring the ring back.
    if (navigating || event.key === "Enter" || event.key === " ") {
      (event.target as Element | null)?.removeAttribute?.(QUIET_FOCUS_ATTRIBUTE);
    }
  };
  const onClick = (event: MouseEvent) => {
    const element = focusableOf(event.target);
    if (!element) return;
    // Enter, Space and element.click() send a click with detail 0.
    if (event.detail === 0) {
      clicked.delete(element);
      return;
    }
    clicked.add(element);
    // Reached with Tab, then clicked: the ring goes with the click.
    if (element === doc.activeElement) element.setAttribute(QUIET_FOCUS_ATTRIBUTE, "");
  };
  const onFocusIn = (event: FocusEvent) => {
    const element = event.target as Element | null;
    if (!element || !clicked.has(element)) return;
    if (navigating) clicked.delete(element);
    else element.setAttribute(QUIET_FOCUS_ATTRIBUTE, "");
  };
  const onFocusOut = (event: FocusEvent) => {
    (event.target as Element | null)?.removeAttribute?.(QUIET_FOCUS_ATTRIBUTE);
  };

  // Capture: a popup that stops propagation must not hide the event.
  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("keydown", onKeyDown, true);
  doc.addEventListener("click", onClick, true);
  doc.addEventListener("focusin", onFocusIn, true);
  doc.addEventListener("focusout", onFocusOut, true);
  return () => {
    doc.removeEventListener("pointerdown", onPointerDown, true);
    doc.removeEventListener("keydown", onKeyDown, true);
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("focusin", onFocusIn, true);
    doc.removeEventListener("focusout", onFocusOut, true);
  };
}
