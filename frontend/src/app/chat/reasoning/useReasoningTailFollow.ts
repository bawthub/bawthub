"use client";

import React from "react";

const TAIL_THRESHOLD_PX = 8;

function isAtTail(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= TAIL_THRESHOLD_PX;
}

/** Keeps a live text viewport pinned (reasoning, a tool call being written)
 *  unless the reader scrolls away. */
export function useReasoningTailFollow(enabled: boolean, content: string) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const followingRef = React.useRef(true);
  const wasEnabledRef = React.useRef(false);

  const frameRef = React.useRef<number | null>(null);
  // Last scrollTop this hook wrote. The scroll event for that write can land
  // after more text arrived, so "not at tail" alone is not a reader scroll-up;
  // only a scrollTop below our own write is.
  const autoTopRef = React.useRef(Number.POSITIVE_INFINITY);

  // TASK-2052: reading scrollHeight forces a synchronous layout of the whole
  // body. Content changes and ResizeObserver callbacks both request a follow,
  // so coalesce them into a single read/write per animation frame.
  const scrollToTail = React.useCallback(() => {
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      const element = scrollRef.current;
      if (!element || !followingRef.current) return;
      element.scrollTop = element.scrollHeight;
      autoTopRef.current = element.scrollTop;
    });
  }, []);

  React.useEffect(() => () => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
  }, []);

  const onScroll = React.useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    followingRef.current = isAtTail(element) || element.scrollTop >= autoTopRef.current - 1;
    // Once the reader leaves, only returning to the tail resumes following.
    if (!followingRef.current) autoTopRef.current = Number.POSITIVE_INFINITY;
  }, []);

  React.useLayoutEffect(() => {
    if (!enabled) {
      wasEnabledRef.current = false;
      return;
    }
    if (!wasEnabledRef.current) {
      wasEnabledRef.current = true;
      followingRef.current = true;
      // Before paint, so a pane opened mid-stream never flashes its first lines.
      const element = scrollRef.current;
      if (element) {
        element.scrollTop = element.scrollHeight;
        autoTopRef.current = element.scrollTop;
      }
    }
    scrollToTail();
  }, [content, enabled, scrollToTail]);

  React.useLayoutEffect(() => {
    if (!enabled) return;
    const scrollElement = scrollRef.current;
    const contentElement = contentRef.current;
    if (!scrollElement || !contentElement) return;

    const observer = new ResizeObserver(scrollToTail);
    observer.observe(scrollElement);
    observer.observe(contentElement);
    return () => observer.disconnect();
  }, [enabled, scrollToTail]);

  return { scrollRef, contentRef, onScroll };
}
