"use client";

/**
 * TASK-4753: what this browser last saw for a person, so a page draws in its
 * final arrangement at once instead of in its defaults. Only a starting point:
 * the server is still read every time, and its answer replaces this.
 *
 * Never keep something here that must not be shown stale, such as a balance or
 * an approval; hold its place with useHeldPlace instead.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAppStore } from "./useAppStore";

const PREFIX = "bawthub:last-known:";
const storageKey = (user: string, name: string) => `${PREFIX}${user}:${name}`;

export function readLastKnown<T>(user: string, name: string): T | undefined {
  try {
    const raw = localStorage.getItem(storageKey(user, name));
    return raw === null ? undefined : JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export function saveLastKnown(user: string, name: string, value: unknown): void {
  if (!user) return;
  try {
    localStorage.setItem(storageKey(user, name), JSON.stringify(value));
  } catch {
    // Storage may be off or full; the page then starts from its defaults.
  }
}

/** On sign-out: the next person on this browser finds nothing of this one's. */
export function clearLastKnown(): void {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) localStorage.removeItem(key);
  } catch {
    // Storage is off, so nothing was kept.
  }
}

/** `current` once it is known, and until then what it was last time. */
export function useLastKnown<T>(name: string, current: T | undefined): T | undefined {
  const user = useAppStore((state) => state.selectedUser);
  const [before] = useState(() => ({ user, value: readLastKnown<T>(user, name) }));
  const saved = useRef({ user, value: undefined as T | undefined });
  useEffect(() => {
    // After a switch of person, a value that hasn't changed is still the previous person's.
    if (current === undefined || (saved.current.user !== user && saved.current.value === current)) return;
    saved.current = { user, value: current };
    saveLastKnown(user, name, current);
  }, [user, name, current]);
  if (current !== undefined) return current;
  return before.user === user ? before.value : undefined;
}

/** React Query options that start a list from what it was last time and still read it. */
export function startFromLastKnown<T>(user: string, name: string) {
  return { initialData: () => readLastKnown<T>(user, name), initialDataUpdatedAt: 0 };
}

/**
 * What such a query has: `loaded` once the server or an event has answered,
 * and nothing at all when the first read failed, so an old list never passes
 * for the current one.
 */
export function keptQuery<T>(query: { data: T | undefined; dataUpdatedAt: number; isError: boolean }): { data: T | undefined; loaded: boolean } {
  const loaded = query.dataUpdatedAt > 0;
  return { data: loaded || !query.isError ? query.data : undefined, loaded };
}

/** Heights by pane width: a section wraps differently on each. */
type Heights = Record<string, number>;
const WIDTHS_KEPT = 8;

function heightAt(heights: Heights, width: number): number | undefined {
  const nearest = Object.keys(heights).sort((a, b) => Math.abs(+a - width) - Math.abs(+b - width))[0];
  return nearest === undefined ? undefined : heights[nearest];
}

/**
 * Keeps a section's place while it loads: until `ready` the element is as tall
 * as the section was last time, so nothing below it moves when it arrives.
 * `present` says whether the section has anything to show once it is ready.
 * Returns the ref for that element and `held`, true while there is a place to keep. A null name keeps none.
 */
export function useHeldPlace<T extends HTMLElement>(name: string | null, { ready, present }: { ready: boolean; present: boolean }) {
  const user = useAppStore((state) => state.selectedUser);
  const key = name && `height:${name}`;
  const [heights] = useState<Heights>(() => key && readLastKnown<Heights>(user, key) || {});
  const ref = useRef<T>(null);
  const held = !ready && Object.keys(heights).length > 0;

  // Before paint, so the first frame already has the room.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !held) return;
    element.style.minHeight = `${heightAt(heights, element.getBoundingClientRect().width) ?? 0}px`;
    return () => { element.style.minHeight = ""; };
  }, [held, heights]);

  useEffect(() => {
    if (!key || !ready) return;
    const element = ref.current;
    if (!present || !element) { saveLastKnown(user, key, {}); return; }
    const observer = new ResizeObserver(() => {
      const { width, height } = element.getBoundingClientRect();
      if (!width || !height) return;
      const at = String(Math.round(width));
      const others = Object.entries(readLastKnown<Heights>(user, key) ?? {}).filter(([other]) => other !== at);
      saveLastKnown(user, key, Object.fromEntries([...others.slice(1 - WIDTHS_KEPT), [at, height]]));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ready, present, user, key]);

  return [ref, held] as const;
}
