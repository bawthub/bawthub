/**
 * Escape closes only the topmost open ViewportOverlay (TASK-1407). One shared
 * window listener in the bubble phase walks a stack of open overlays, so a
 * nested overlay closes before the one under it, and a control that already
 * handled Escape (preventDefault, stopPropagation, or a listenTopmostEscape
 * child dialog) keeps the overlay open.
 */
type Closer = { close: () => void };

const stack: Closer[] = [];
let detach: (() => void) | null = null;

/**
 * A popup control inside an overlay (Select, combobox) claims Escape only while
 * it is open. Consuming it while closed would leave the overlay unclosable.
 * Returns whether the control handled the key.
 */
export function consumeSelectEscape(event: { preventDefault(): void }, open: boolean): boolean {
  if (!open) return false;
  event.preventDefault();
  return true;
}

export function pushOverlayEscape(target: EventTarget, close: () => void): () => void {
  const entry: Closer = { close };
  stack.push(entry);
  if (!detach) {
    const onKey = (event: Event) => {
      if ((event as KeyboardEvent).key !== "Escape" || event.defaultPrevented) return;
      const top = stack[stack.length - 1];
      if (!top) return;
      event.preventDefault();
      top.close();
    };
    target.addEventListener("keydown", onKey);
    detach = () => target.removeEventListener("keydown", onKey);
  }
  return () => {
    const index = stack.indexOf(entry);
    if (index >= 0) stack.splice(index, 1);
    if (stack.length === 0 && detach) {
      detach();
      detach = null;
    }
  };
}
