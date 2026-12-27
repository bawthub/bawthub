/**
 * Whether a popup made for typing (PopupShell's keyboardViewport) fills a phone
 * screen. Its bottom edge is a text box or its buttons, so live notices move to a
 * slim strip over its title, and bot messages go to the event log only (TASK-4328).
 */
import { useEffect, useSyncExternalStore } from "react";
import { useQuietBotMessages } from "@/lib/notifications/botMessages";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { readVisibleViewport } from "./visibleViewport";

/** The same widths as Tailwind's max-sm. */
const PHONE_WIDTH = "(max-width: 639.98px)";

const listeners = new Set<() => void>();
let open = 0;

function change(by: 1 | -1): void {
  open += by;
  for (const fn of listeners) fn();
}

/** PopupShell calls this for a popup on the page itself. */
export function useMarkTypingPopup(typing: boolean): void {
  const marked = useMediaQuery(PHONE_WIDTH) && typing;
  useQuietBotMessages(marked);
  useEffect(() => {
    if (!marked) return;
    change(1);
    return () => change(-1);
  }, [marked]);
}

function subscribe(fn: () => void): () => void {
  const viewport = window.visualViewport;
  listeners.add(fn);
  viewport?.addEventListener("resize", fn);
  viewport?.addEventListener("scroll", fn);
  return () => {
    listeners.delete(fn);
    viewport?.removeEventListener("resize", fn);
    viewport?.removeEventListener("scroll", fn);
  };
}

/** The visible area in px while one is open (an iPhone moves its top with the
 *  keyboard up), or null when none is. */
export function useTypingPopupArea(): { top: number; height: number } | null {
  const top = useSyncExternalStore(subscribe, () => (open > 0 ? readVisibleViewport()?.offsetTop ?? 0 : null), () => null);
  const height = useSyncExternalStore(subscribe, () => readVisibleViewport()?.height ?? window.innerHeight, () => 0);
  return top === null ? null : { top, height };
}
