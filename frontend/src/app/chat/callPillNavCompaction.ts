/**
 * TASK-3047: the desktop call pill never covers the menu. When the menu row plus
 * the pill no longer fit the bar, the menu's labels drop to icons first
 * (data-call-compact on the nav; CSS hides [data-nav-label]). The menu comes back
 * labelled only once the bar is as wide as the labelled row needed, so it never
 * flips back and forth.
 */

export type CallCompactState = { compact: boolean; labelledWidth: number | null };

export function decideCallCompact(
  prev: CallCompactState,
  m: { hasPill: boolean; scrollWidth: number; clientWidth: number },
): CallCompactState {
  if (!m.hasPill) return { compact: false, labelledWidth: null };
  if (!prev.compact) {
    return m.scrollWidth > m.clientWidth + 1
      ? { compact: true, labelledWidth: m.scrollWidth }
      : { compact: false, labelledWidth: null };
  }
  if (prev.labelledWidth != null && m.clientWidth >= prev.labelledWidth) return { compact: false, labelledWidth: null };
  return prev;
}

/** Watches the desktop nav row and toggles data-call-compact on it. Returns the cleanup. */
export function attachCallPillCompaction(nav: HTMLElement): () => void {
  let state: CallCompactState = { compact: false, labelledWidth: null };
  let frame = 0;
  const update = () => {
    frame = 0;
    const pill = nav.querySelector<HTMLElement>(".call-bar-pill");
    const hasPill = !nav.dataset.phoneNav && !!pill && pill.offsetWidth > 0;
    const next = decideCallCompact(state, { hasPill, scrollWidth: nav.scrollWidth, clientWidth: nav.clientWidth });
    if (next.compact !== state.compact) {
      if (next.compact) nav.dataset.callCompact = "";
      else delete nav.dataset.callCompact;
      // Labels changed width: measure again on the next frame.
      schedule();
    }
    state = next;
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };
  const content = new Set<Element>();
  const ro = new ResizeObserver(schedule);
  const observeContent = () => {
    const el = nav.querySelector("[data-app-nav-links]");
    if (el && !content.has(el)) {
      content.add(el);
      ro.observe(el);
    }
    schedule();
  };
  ro.observe(nav);
  // The pill mounting/unmounting and the content node changing (phone/desktop).
  const mo = new MutationObserver(observeContent);
  mo.observe(nav, { childList: true, subtree: true });
  observeContent();
  return () => {
    ro.disconnect();
    mo.disconnect();
    if (frame) cancelAnimationFrame(frame);
    delete nav.dataset.callCompact;
  };
}
