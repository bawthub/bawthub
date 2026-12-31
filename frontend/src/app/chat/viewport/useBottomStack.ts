import { useCallback, useLayoutEffect, useState, type RefObject } from "react";

/** An open queue is a list to read: nothing shows through it (TASK-5029). */
const BAR = "[data-chat-navigator], [data-changed-files-dock], [data-queue-dock]:not([data-open])";

/** How far the message list slides under the docked bar: the bar's height
 *  while it is the first visible row above the composer, otherwise nothing
 *  (a held queue or a question on top of it is solid, not glass). */
export function historyOverlap(stack: HTMLElement): number {
  const bar = stack.querySelector<HTMLElement>(BAR)?.getBoundingClientRect();
  return bar && bar.top - stack.getBoundingClientRect().top < 1 ? bar.height : 0;
}

/**
 * Tracks the rows docked under the message list: returns their height, and
 * sets `--chat-history-overlap` on the pane (globals.css). Call it before
 * useChatScrollLock, whose effects read that overlap in the same commit; the
 * observer catches rows that come or go on their own.
 *
 * TASK-4312: measured, not a CSS `:has(… :first-child …)`. iOS keeps such a
 * rule's old result when a row is inserted or removed, and the messages then
 * covered the held-queue strip after Stop.
 */
export function useBottomStack(ref: RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(0);
  const measure = useCallback(() => {
    const stack = ref.current;
    if (!stack) return;
    stack.parentElement?.style.setProperty("--chat-history-overlap", `${historyOverlap(stack)}px`);
    setHeight(Math.round(stack.getBoundingClientRect().height));
  }, [ref]);
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [ref, measure]);
  return height;
}
