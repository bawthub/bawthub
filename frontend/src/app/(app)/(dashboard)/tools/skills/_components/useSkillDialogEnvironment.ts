import { useLayoutEffect, type RefObject } from "react";

/** Local to Skills: the shared shell portals/handles Escape, but doesn't trap Tab
 * or lock the routed pane's scroller. Never lock window.scrollY instead. */
export function useSkillDialogEnvironment(body: RefObject<HTMLDivElement | null>, open: boolean) {
  // Release background inertness before ViewportOverlay's passive cleanup
  // returns focus to its trigger.
  useLayoutEffect(() => {
    if (!open) return;
    const dialog = body.current?.closest<HTMLElement>('[role="dialog"]');
    if (!dialog) return;
    const scrollers = Array.from(new Set<HTMLElement>([
      document.documentElement, document.body,
      ...document.querySelectorAll<HTMLElement>(".app-scroll-container"),
    ]));
    const scrollState = scrollers.map((element) => ({
      element, overflow: element.style.overflow, top: element.scrollTop, left: element.scrollLeft,
    }));
    for (const { element } of scrollState) element.style.overflow = "hidden";
    // The portal is a body child. Inert only its background, not future nested
    // popup portals; preserve any pre-existing inert state on cleanup.
    const background = Array.from(document.body.children)
      .filter((element): element is HTMLElement => element instanceof HTMLElement && element !== dialog && !element.contains(dialog))
      .map((element) => ({ element, inert: element.inert }));
    for (const { element } of background) element.inert = true;

    const controls = () => Array.from(dialog.querySelectorAll<HTMLElement>(
      'button, a[href], input, select, textarea, [tabindex]',
    )).filter((element) => element.tabIndex >= 0 && !element.matches(":disabled")
      && !element.closest("[hidden], [inert]")
      && getComputedStyle(element).display !== "none" && getComputedStyle(element).visibility !== "hidden");
    const containTab = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.defaultPrevented) return;
      const items = controls(), first = items[0], last = items.at(-1);
      if (!first || document.activeElement === dialog
        || (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus({ preventScroll: true });
        if (!first) dialog.focus({ preventScroll: true });
      }
    };
    const containFocus = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || dialog.contains(target)) return;
      // A nested portaled widget/overlay owns its own focus until dismissed.
      if (target.closest('[role="dialog"], [role="listbox"]')) return;
      (controls()[0] ?? dialog).focus({ preventScroll: true });
    };
    dialog.addEventListener("keydown", containTab);
    document.addEventListener("focusin", containFocus);
    if (!dialog.contains(document.activeElement) || document.activeElement === dialog) {
      (controls()[0] ?? dialog).focus({ preventScroll: true });
    }
    return () => {
      dialog.removeEventListener("keydown", containTab);
      document.removeEventListener("focusin", containFocus);
      for (const { element, inert } of background) element.inert = inert;
      for (const { element, overflow, top, left } of scrollState) {
        element.style.overflow = overflow;
        // The browser clamps naturally if a saved assignment changed membership
        // in the active filter. Keep the closest available catalog position.
        element.scrollTop = top;
        element.scrollLeft = left;
      }
    };
  }, [body, open]);
}
