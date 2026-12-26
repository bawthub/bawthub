"use client";

import { useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { UNSAFE_NavigationContext as NavigationContext, type Navigator, type To } from "react-router-dom";

/** Whether a navigation may happen: now, or once the user has answered. */
type Verdict = boolean | Promise<boolean>;
export type NavigationGuard = (next: URL, current: URL) => Verdict;

const guards = new Set<NavigationGuard>();

/** Consult `guard` before every in-app navigation until the returned cleanup runs. */
export function guardNavigation(guard: NavigationGuard): () => void {
  guards.add(guard);
  return () => { guards.delete(guard); };
}

/** Every guard in turn, so two of them never ask at once. */
function allowed(next: URL, current: URL, asked: readonly NavigationGuard[] = [...guards]): Verdict {
  for (const [i, guard] of asked.entries()) {
    const verdict = guard(next, current);
    if (verdict === false) return false;
    if (verdict !== true) return verdict.then((ok) => ok && allowed(next, current, asked.slice(i + 1)));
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

const historyIndex = () => (window.history.state as { idx?: number } | null)?.idx;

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
  const at = useRef<{ url: URL; index: number | undefined } | null>(null);

  const guarded = useMemo(() => {
    const go = (method: "push" | "replace"): Navigator["push"] => (to: To, state, options) => {
      const next = new URL(navigator.createHref(to), window.location.href);
      const leave = () => {
        navigator[method](to, state, options);
        at.current = { url: new URL(window.location.href), index: historyIndex() };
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
    at.current = { url: new URL(window.location.href), index: historyIndex() };
    let returning = false;
    /** The entry a held Back or Forward is now allowed to reach. */
    let agreed: number | undefined;
    const onPop = (event: PopStateEvent) => {
      if (returning) {
        returning = false;
        event.stopImmediatePropagation();
        return;
      }
      const from = at.current;
      const next = { url: new URL(window.location.href), index: historyIndex() };
      const delta = from?.index === undefined || next.index === undefined ? 0 : from.index - next.index;
      const alreadyAgreed = agreed !== undefined && next.index === agreed;
      agreed = undefined;
      const verdict = alreadyAgreed || !from || delta === 0 || allowed(next.url, from.url);
      if (verdict !== true) {
        // The browser has already moved: go back to the entry being kept.
        event.stopImmediatePropagation();
        returning = true;
        window.history.go(delta);
        const target = next.index;
        if (verdict) hold(verdict, () => {
          const here = historyIndex();
          if (target === undefined || here === undefined) return;
          agreed = target;
          window.history.go(target - here);
        });
        return;
      }
      at.current = next;
    };
    window.addEventListener("popstate", onPop, true);
    return () => window.removeEventListener("popstate", onPop, true);
  }, []);

  return <NavigationContext.Provider value={guarded}>{children}</NavigationContext.Provider>;
}
