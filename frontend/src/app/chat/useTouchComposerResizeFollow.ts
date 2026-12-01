"use client";

import { useEffect, type RefObject } from "react";

interface UseTouchComposerResizeFollowArgs {
  isTouchDevice: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onResize: () => void;
}

/**
 * Keep a touch transcript pinned only when wrapped lines change composer height.
 *
 * The old input handler called the scroll controller for every character. That
 * synchronously read/wrote transcript geometry and scheduled follow-up frames,
 * which made mobile typing compete with keyboard and stream layout work.
 * ResizeObserver runs after layout, so ordinary characters stay off that path.
 */
export function useTouchComposerResizeFollow({
  isTouchDevice,
  textareaRef,
  onResize,
}: UseTouchComposerResizeFollowArgs): void {
  useEffect(() => {
    if (!isTouchDevice) return;
    const textarea = textareaRef.current;
    if (!textarea || typeof ResizeObserver === "undefined") return;

    let previousHeight = textarea.getBoundingClientRect().height;
    const observer = new ResizeObserver(([entry]) => {
      const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      if (Math.abs(height - previousHeight) <= 0.5) return;
      previousHeight = height;
      onResize();
    });
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [isTouchDevice, onResize, textareaRef]);
}
