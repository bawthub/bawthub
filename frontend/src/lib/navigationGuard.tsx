"use client";

import { useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { UNSAFE_NavigationContext as NavigationContext, type Navigator, type To } from "react-router-dom";

/** Answers whether a navigation may happen; it may ask the user first. */
export type NavigationGuard = (next: URL, current: URL) => boolean;

const guards = new Set<NavigationGuard>();

/** Consult `guard` before every in-app navigation until the returned cleanup runs. */
export function guardNavigation(guard: NavigationGuard): () => void {
  guards.add(guard);
  return () => { guards.delete(guard); };
}

const allowed = (next: URL, current: URL) => [...guards].every((guard) => guard(next, current));
const historyIndex = () => (window.history.state as { idx?: number } | null)?.idx;

/**
 * Lets a page keep its unsaved edits whichever way the user leaves: a link,
 * Spotlight, a shortcut (all `navigate`), or Back and Forward. React Router's
 * own `useBlocker` needs a data router; the app runs on BrowserRouter. Must be
 * its direct child, so Back is seen here before the router acts on it.
 */
export function NavigationGuards({ children }: { children: ReactNode }) {
  const context = useContext(NavigationContext);
  const { navigator } = context;
  const at = useRef<{ url: URL; index: number | undefined } | null>(null);

  const guarded = useMemo(() => {
    const go = (method: "push" | "replace"): Navigator["push"] => (to: To, state, options) => {
      const next = new URL(navigator.createHref(to), window.location.href);
      if (!allowed(next, new URL(window.location.href))) return;
      navigator[method](to, state, options);
      at.current = { url: new URL(window.location.href), index: historyIndex() };
    };
    const own: Navigator = Object.create(navigator);
    own.push = go("push");
    own.replace = go("replace");
    return { ...context, navigator: own };
  }, [context, navigator]);

  useLayoutEffect(() => {
    at.current = { url: new URL(window.location.href), index: historyIndex() };
    let returning = false;
    const onPop = (event: PopStateEvent) => {
      if (returning) {
        returning = false;
        event.stopImmediatePropagation();
        return;
      }
      const from = at.current;
      const next = { url: new URL(window.location.href), index: historyIndex() };
      const delta = from?.index === undefined || next.index === undefined ? 0 : from.index - next.index;
      if (from && delta !== 0 && !allowed(next.url, from.url)) {
        // The browser has already moved: go back to the entry being kept.
        event.stopImmediatePropagation();
        returning = true;
        window.history.go(delta);
        return;
      }
      at.current = next;
    };
    window.addEventListener("popstate", onPop, true);
    return () => window.removeEventListener("popstate", onPop, true);
  }, []);

  return <NavigationContext.Provider value={guarded}>{children}</NavigationContext.Provider>;
}
