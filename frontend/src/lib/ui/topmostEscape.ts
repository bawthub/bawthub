import { useEffect } from "react";

/**
 * Claim Escape for the topmost dialog. Stacked dialogs (BlockedReasonDialog
 * over TaskModal) each listen on window in the bubble phase, so one Escape
 * would close both. A capture-phase window listener runs before every
 * bubble-phase one, and stopImmediatePropagation keeps the event from
 * reaching the dialogs underneath. Returns the cleanup.
 */
export function listenTopmostEscape(target: EventTarget, onEscape: () => void): () => void {
  const onKey = (event: Event) => {
    if ((event as KeyboardEvent).key !== "Escape") return;
    event.stopImmediatePropagation();
    onEscape();
  };
  target.addEventListener("keydown", onKey, { capture: true });
  return () => target.removeEventListener("keydown", onKey, { capture: true });
}

/** listenTopmostEscape on window while `active`, for a dialog stacked over another. */
export function useTopmostEscape(active: boolean, onEscape: () => void): void {
  useEffect(() => (active ? listenTopmostEscape(window, onEscape) : undefined), [active, onEscape]);
}
