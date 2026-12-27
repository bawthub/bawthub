/**
 * Escape closes only the topmost open layer (TASK-1407): a dialog, menu or
 * popover. One shared window listener in the bubble phase walks a stack of open
 * layers, so a nested one closes before the one under it, and a control that
 * already handled Escape (preventDefault or stopPropagation) keeps them open.
 * Components register through useOverlayEscape.
 */
/** `target`: the window the overlay opened in; each window's Escape closes only its own topmost overlay. */
type Closer = { close: () => void; modal: boolean; target: EventTarget };

const stack: Closer[] = [];
/** One shared keydown listener per window that has an open overlay (a Document PiP window has its own). */
const listeners = new Map<EventTarget, { count: number; detach: () => void }>();
const modalListeners = new Set<() => void>();

/**
 * TASK-3047: how many open overlays cover the page (modals, drawers). A dialog
 * portaled over the call's composer leaves the composer "intersecting", so the
 * call follower card reads this to know the composer is covered. Event-driven:
 * subscribers are called on every open and close.
 */
export function openModalOverlays(): number {
  return stack.reduce((n, e) => n + (e.modal ? 1 : 0), 0);
}

export function subscribeModalOverlays(listener: () => void): () => void {
  modalListeners.add(listener);
  return () => { modalListeners.delete(listener); };
}

function notifyModal() {
  for (const l of [...modalListeners]) l();
}

/**
 * Whether `target` has a layer open. For Escape that isn't about closing a layer
 * (leaving a mode, clearing a selection, cancelling a row's edit): the open
 * layer gets the key first.
 */
export function hasOpenOverlay(target: EventTarget): boolean {
  return stack.some((entry) => entry.target === target);
}

/**
 * Closes the topmost overlay of the window `target`, not of the shared stack, so
 * Escape in the page never closes a menu in the pop-out, or vice versa (TASK-3047).
 * False when none is open. Escape and the phone's Back button both end here.
 */
export function closeTopOverlay(target: EventTarget): boolean {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].target !== target) continue;
    stack[i].close();
    return true;
  }
  return false;
}

/**
 * Closes, topmost first, the overlays open in `target` now that are still open
 * when the returned function runs. Each gets its own `close`, so one that asks
 * before losing edits still asks.
 */
export function openOverlaysCloser(target: EventTarget): () => void {
  const open = stack.filter((entry) => entry.target === target).reverse();
  return () => {
    for (const entry of open) if (stack.includes(entry)) entry.close();
  };
}

/** `modal`: the overlay covers the page (counts toward openModalOverlays). */
export function pushOverlayEscape(target: EventTarget, close: () => void, { modal = false }: { modal?: boolean } = {}): () => void {
  const entry: Closer = { close, modal, target };
  stack.push(entry);
  if (modal) notifyModal();
  let l = listeners.get(target);
  if (!l) {
    const onKey = (event: Event) => {
      // An Escape while composing text (IME) cancels the composition, not the layer.
      const { key, isComposing } = event as KeyboardEvent;
      if (key !== "Escape" || isComposing || event.defaultPrevented) return;
      if (closeTopOverlay(target)) event.preventDefault();
    };
    target.addEventListener("keydown", onKey);
    l = { count: 0, detach: () => target.removeEventListener("keydown", onKey) };
    listeners.set(target, l);
  }
  l.count++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const index = stack.indexOf(entry);
    if (index >= 0) stack.splice(index, 1);
    const cur = listeners.get(target);
    if (cur && --cur.count === 0) {
      cur.detach();
      listeners.delete(target);
    }
    if (modal) notifyModal();
  };
}
