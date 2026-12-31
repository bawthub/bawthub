import { useEffect, type RefObject } from "react";
import { isAtFollowedEnd, readScrollGeometry } from "./followedEnd";
import { backgroundScrollAction } from "./scrollInput";

/** Arrow-key step when the transcript scrolls from the page background. */
const KEYBOARD_LINE_PX = 48;

/**
 * Scroll keys from the page background, and Page Up/Down from the composer,
 * drive the transcript (TASK-2669); see backgroundScrollAction. Every move goes
 * through the scroll lock's own reader-move path, so stick-to-bottom keeps a
 * scroll up, and paging down onto the bottom resumes following.
 */
export function useBackgroundScrollKeys({ scrollContainerRef, scrollPage, scrollUserTo, scrollToEnd, unlockAndFollow, threshold }: {
  scrollContainerRef: RefObject<HTMLElement | null>;
  scrollPage: (direction: "previous" | "next") => void;
  scrollUserTo: (targetTop: (el: HTMLElement) => number) => void;
  scrollToEnd: () => void;
  unlockAndFollow: () => void;
  /** Same bottom threshold the scroll lock re-follows within. */
  threshold: number;
}) {
  // Bubble phase, so dialogs, shortcuts and local key owners go first.
  useEffect(() => {
    const handleBackgroundKey = (event: KeyboardEvent) => {
      const el = scrollContainerRef.current;
      if (!el?.isConnected) return;
      const action = backgroundScrollAction(event, event.target instanceof Element ? event.target : null, el);
      if (!action) return;
      const doc = el.ownerDocument;
      const visible = (node: Element) => node.getClientRects().length > 0;
      // Split panes: with more than one transcript a background key has no single owner.
      const transcripts = [...doc.querySelectorAll(".chat-transcript")].filter(visible);
      if (transcripts.length !== 1 || transcripts[0] !== el) return;
      if ([...doc.querySelectorAll('dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"]')].some(visible)) return;
      event.preventDefault();
      if (action.kind === "bottom") { scrollToEnd(); return; }
      if (action.kind === "page") scrollPage(action.direction);
      else if (action.kind === "top") scrollUserTo(() => 0);
      else scrollUserTo((node) => Math.max(0, Math.min(node.scrollHeight - node.clientHeight, node.scrollTop + action.direction * KEYBOARD_LINE_PX)));
      const downward = (action.kind === "page" && action.direction === "next") || (action.kind === "line" && action.direction === 1);
      if (downward && isAtFollowedEnd(readScrollGeometry(el), threshold)) unlockAndFollow();
    };
    window.addEventListener("keydown", handleBackgroundKey);
    return () => window.removeEventListener("keydown", handleBackgroundKey);
  }, [scrollContainerRef, scrollPage, scrollUserTo, scrollToEnd, unlockAndFollow, threshold]);
}
