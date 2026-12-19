/**
 * TASK-3497: the lite part of the app stream's URL. "" when lite mode is
 * off; otherwise the focus set. A bot coming on screen changes the key at
 * once (its stream must start in full now); a bot leaving is debounced, so a
 * quick switch back and forth doesn't churn the connection.
 */
import { useEffect, useState } from "react";
import { getFocusSet, subscribeFocus } from "./focusRegistry";
import { isLiteMode, subscribeLiteMode } from "./liteMode";

export const LITE_DEMOTE_DEBOUNCE_MS = 3000;

export function liteQuery(key: string): string {
  if (!key) return "";
  const bots = key.slice("lite:".length).split(",").filter(Boolean);
  return "&lite=1" + bots.map((b) => `&lite_focus=${encodeURIComponent(b)}`).join("");
}

function keyOf(bots: string[]): string {
  return isLiteMode() ? `lite:${bots.join(",")}` : "";
}

export function useLiteStreamKey(): string {
  const [key, setKey] = useState(() => keyOf(getFocusSet()));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let current = keyOf(getFocusSet());
    const update = () => {
      const next = keyOf(getFocusSet());
      if (next === current) return;
      const prevBots = new Set(current.slice(5).split(",").filter(Boolean));
      const added = !current || !next || getFocusSet().some((b) => !prevBots.has(b));
      if (timer) { clearTimeout(timer); timer = null; }
      if (added) { current = next; setKey(next); return; }
      timer = setTimeout(() => { timer = null; current = keyOf(getFocusSet()); setKey(current); }, LITE_DEMOTE_DEBOUNCE_MS);
    };
    const offFocus = subscribeFocus(update);
    const offLite = subscribeLiteMode(update);
    queueMicrotask(() => setKey(keyOf(getFocusSet()))); // focus registered before this effect
    return () => { offFocus(); offLite(); if (timer) clearTimeout(timer); };
  }, []);
  return key;
}
