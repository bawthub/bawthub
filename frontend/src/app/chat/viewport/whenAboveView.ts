/**
 * TASK-3962: lets something in the transcript fold itself only once the reader
 * can no longer see it. It decides when; the scroll controller keeps the page
 * still (contentFloor.ts). iOS Safari has no scroll anchoring to do that for us.
 */

/** When each transcript's current scroll gesture ends. During one the controller
 *  leaves scrollTop alone, so a fold then would move the page under the finger. */
const gestureEnds = new WeakMap<Element, () => number>();

export function shareGestureEnd(container: Element, end: () => number): () => void {
  gestureEnds.set(container, end);
  return () => { gestureEnds.delete(container); };
}

/** The scrolling transcript around `el`, or null outside one. */
export function transcriptOf(el: Element): HTMLElement | null {
  return el.closest("[data-chat-natural-content]")?.parentElement?.parentElement ?? null;
}

const isAbove = (el: Element, container: Element) =>
  el.getBoundingClientRect().bottom <= container.getBoundingClientRect().top;

const isBelow = (el: Element, container: Element) =>
  el.getBoundingClientRect().top >= container.getBoundingClientRect().bottom;

/** Calls `fold` once, when `el` is fully above the visible area and the reader
 *  isn't scrolling; with `below`, also when it is fully below it. Returns a cancel function. */
export function whenAboveView(el: Element, container: Element, fold: () => void, below = false): () => void {
  let above = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const attempt = () => {
    clearTimeout(retry);
    if (!above) return;
    const wait = (gestureEnds.get(container)?.() ?? 0) - Date.now();
    if (wait > 0) { retry = setTimeout(attempt, wait + 1); return; }
    if (!isAbove(el, container) && !(below && isBelow(el, container))) return;
    cancel();
    fold();
  };
  // The root reaches far below the fold, so "not intersecting" only means above:
  // a jump straight past the element is still noticed.
  const observer = new IntersectionObserver((entries) => {
    above = !entries[entries.length - 1].isIntersecting;
    attempt();
  }, { root: container, rootMargin: below ? undefined : "0px 0px 10000000px 0px" });
  const cancel = () => { observer.disconnect(); clearTimeout(retry); };
  observer.observe(el);
  return cancel;
}
