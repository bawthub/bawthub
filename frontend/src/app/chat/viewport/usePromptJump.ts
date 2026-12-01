import { useLayoutEffect, useRef, type RefObject } from "react";
import type { Virtualizer } from "@tanstack/react-virtual";
import type { PromptJumpRequest } from "./usePromptNavigation";

/** Land a navigator request; a transcript rebase may restart it before it settles. */
export function usePromptJump(
  request: PromptJumpRequest | null,
  targetIndex: number,
  scrollContainerRef: RefObject<HTMLDivElement | null>,
  virtualizer: Pick<Virtualizer<HTMLDivElement, Element>, "scrollToIndex">,
  onSettled?: () => void,
) {
  const settledRequestId = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!request) {
      settledRequestId.current = null;
      return;
    }
    if (settledRequestId.current === request.requestId) return;

    let cancelled = false;
    let attempts = 0;
    const finish = () => {
      settledRequestId.current = request.requestId;
      onSettled?.();
    };
    if (targetIndex < 0) {
      finish();
      return;
    }

    const settle = () => {
      if (cancelled) return;
      if (attempts >= 18) {
        finish();
        return;
      }
      attempts += 1;
      const el = scrollContainerRef.current;
      const row = el?.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(request.messageId)}"]`);
      if (!el || !row) {
        virtualizer.scrollToIndex(targetIndex, { align: "center" });
        setTimeout(settle, 70);
        return;
      }
      // The virtual list starts below the transcript inset. Center the actual
      // row, or a short neighboring card can become the next seek's origin.
      const rowRect = row.getBoundingClientRect();
      const containerRect = el.getBoundingClientRect();
      const delta = (rowRect.top + rowRect.bottom - containerRect.top - containerRect.bottom) / 2;
      const target = Math.min(Math.max(0, el.scrollHeight - el.clientHeight), Math.max(0, el.scrollTop + delta));
      if (Math.abs(target - el.scrollTop) <= 1) {
        finish();
        return;
      }
      el.scrollTop = target;
      requestAnimationFrame(settle);
    };

    requestAnimationFrame(settle);
    return () => { cancelled = true; };
  }, [onSettled, request, scrollContainerRef, targetIndex, virtualizer]);
}
