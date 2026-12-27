"use client";

import { useContext, useEffect, useLayoutEffect, useMemo, type ReactNode } from "react";
import { UNSAFE_NavigationContext as NavigationContext, type Navigator, type To } from "react-router-dom";
import { closeTopOverlay, hasOpenOverlay } from "./ui/overlayStack";

/** Whether a navigation may happen: now, or once the user has answered. */
type Verdict = boolean | Promise<boolean>;
/** `back`: the browser is going back, whether by its button, a swipe or a key. */
export type NavigationGuard = (next: URL, current: URL, back: boolean) => Verdict;

const guards = new Set<NavigationGuard>();

/** Consult `guard` before every in-app navigation until the returned cleanup runs. */
export function guardNavigation(guard: NavigationGuard): () => void {
  guards.add(guard);
  return () => { guards.delete(guard); };
}

/** Every guard in turn, so two of them never ask at once. */
function allowed(next: URL, current: URL, back = false, asked: readonly NavigationGuard[] = [...guards]): Verdict {
  for (const [i, guard] of asked.entries()) {
    const verdict = guard(next, current, back);
    if (verdict === false) return false;
    if (verdict !== true) return verdict.then((ok) => ok && allowed(next, current, back, asked.slice(i + 1)));
  }
  return true;
}
/** The navigation waiting for an answer. A newer one takes its place. */
let held: (() => void) | null = null;
function hold(verdict: Promise<boolean>, leave: () => void) {
  held = leave;
  void verdict.then((ok) => {
    if (held !== leave) return;
    held = null;
    if (ok) leave();
  });
}

/** `spare`: see settleSpare. `onward`: a page was opened from the spare entry, so there is one after it. */
const historyState = () => window.history.state as { idx?: number; spare?: boolean; onward?: boolean } | null;
const historyIndex = () => historyState()?.idx;

/** The history entry on screen, as last seen here. */
let at: { url: URL; index: number | undefined; spare: boolean } | null = null;
const here = () => ({ url: new URL(window.location.href), index: historyIndex(), spare: historyState()?.spare === true });

/** The full-screen viewers open now, each with the history entry it opened on. */
const viewers = new Set<{ index: number | undefined }>();
/**
 * A step made here is on its way: back to a kept entry (to close the viewer on
 * it, for "close"), or off the spare one.
 */
let moving: "return" | "close" | "drop" | null = null;
/** The address and state the dropped spare entry had: its page is still the one on screen. */
let carried: { url: string; state: object } | null = null;

/**
 * On the first page of a tab, Back would leave the app before anything here
 * hears of it. A viewer opened there adds a second entry for the same page, so
 * Back has somewhere to go; it is dropped again once no viewer is open. Going
 * `forward` onto it continues to the page opened from it, if there is one.
 */
function settleSpare(forward = false) {
  if (moving || !at) return;
  if (viewers.size > 0) {
    if (historyIndex() !== 0) return;
    window.history.pushState({ ...historyState(), idx: 1, spare: true }, "", window.location.href);
    at = here();
    for (const viewer of viewers) viewer.index = 1;
  } else if (historyState()?.spare) {
    if (forward && historyState()?.onward) {
      window.history.forward();
      return;
    }
    carried = { url: window.location.href, state: { ...historyState(), idx: 0, spare: undefined, onward: undefined } };
    moving = "drop";
    window.history.back();
  }
}

/**
 * While `open`, the browser's Back closes this full-screen viewer (a picture, a
 * diagram, a diff, a file) or edit window and keeps the page under it
 * (TASK-4296). Anything open over the viewer closes first. Closing it another
 * way leaves no extra step. The viewer registers with useOverlayEscape as well:
 * that is what closes it, so one that asks before losing edits asks here too.
 */
export function useBackClosesViewer(open = true): void {
  useEffect(() => {
    if (!open) return;
    const viewer = { index: historyIndex() };
    viewers.add(viewer);
    settleSpare();
    return () => {
      viewers.delete(viewer);
      // Not at once: whatever closed it may be opening another, or leaving the page.
      setTimeout(settleSpare, 0);
    };
  }, [open]);
}

/** Back from the entry a viewer opened on is that viewer's; a popup opened over it has its own entry. */
function backClosesViewer(from: number | undefined): boolean {
  return [...viewers].some((viewer) => viewer.index === from) && hasOpenOverlay(window);
}

/**
 * Lets a page keep its unsaved edits whichever way the user leaves: a link,
 * Spotlight, a shortcut (all `navigate`), or Back and Forward. React Router's
 * own `useBlocker` needs a data router; the app runs on BrowserRouter. Must be
 * its direct child, so Back is seen here before the router acts on it.
 *
 * A guard that asks holds the navigation: the page stays, and the latest held
 * navigation happens if the user agrees to leave.
 */
export function NavigationGuards({ children }: { children: ReactNode }) {
  const context = useContext(NavigationContext);
  const { navigator } = context;

  const guarded = useMemo(() => {
    const go = (method: "push" | "replace"): Navigator["push"] => (to: To, state, options) => {
      const next = new URL(navigator.createHref(to), window.location.href);
      const leave = () => {
        const { spare, onward } = historyState() ?? {};
        const mark = (marks: object) => window.history.replaceState({ ...historyState(), ...marks }, "", window.location.href);
        if (spare && method === "push") mark({ onward: true });
        navigator[method](to, state, options);
        // The router writes a state of its own; the entry is still the spare one.
        if (spare && method === "replace") mark({ spare, onward });
        at = here();
      };
      const verdict = allowed(next, new URL(window.location.href));
      if (verdict === true) leave();
      else if (verdict) hold(verdict, leave);
    };
    const own: Navigator = Object.create(navigator);
    own.push = go("push");
    own.replace = go("replace");
    return { ...context, navigator: own };
  }, [context, navigator]);

  useLayoutEffect(() => {
    at = here();
    moving = null;
    carried = null;
    /** The entry a held Back or Forward is now allowed to reach. */
    let agreed: number | undefined;
    const onPop = (event: PopStateEvent) => {
      if (moving) {
        const done = moving;
        moving = null;
        event.stopImmediatePropagation();
        if (done === "drop") {
          if (carried && carried.url !== window.location.href) window.history.replaceState(carried.state, "", carried.url);
          carried = null;
          at = here();
        }
        // Only now: a close that changes the address must change this entry's.
        if (done === "close") closeTopOverlay(window);
        settleSpare();
        return;
      }
      const from = at;
      const next = here();
      const delta = from?.index === undefined || next.index === undefined ? 0 : from.index - next.index;
      if (delta < 0 && next.spare && !historyState()?.onward) {
        // Forward onto a spare entry left behind: nothing is there, and its address may be old.
        event.stopImmediatePropagation();
        moving = "drop";
        window.history.back();
        return;
      }
      const alreadyAgreed = agreed !== undefined && next.index === agreed;
      agreed = undefined;
      const closes = !alreadyAgreed && delta > 0 && backClosesViewer(from?.index);
      const verdict = alreadyAgreed || !from || delta === 0 || (!closes && allowed(next.url, from.url, delta > 0));
      if (verdict !== true) {
        // The browser has already moved: go back to the entry being kept.
        event.stopImmediatePropagation();
        moving = closes ? "close" : "return";
        window.history.go(delta);
        const target = next.index;
        if (verdict) hold(verdict, () => {
          const index = historyIndex();
          if (target === undefined || index === undefined) return;
          agreed = target;
          window.history.go(target - index);
        });
        return;
      }
      at = next;
      settleSpare(delta < 0);
    };
    window.addEventListener("popstate", onPop, true);
    settleSpare(); // left by a reload with a viewer open; the step it makes must be heard
    return () => window.removeEventListener("popstate", onPop, true);
  }, []);

  return <NavigationContext.Provider value={guarded}>{children}</NavigationContext.Provider>;
}
