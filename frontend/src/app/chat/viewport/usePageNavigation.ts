import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useMirrorRef } from "../useMirrorRef";
import type { HistoryPageOutcome, PromptSeekDirection } from "./promptSeek";

interface Options {
  scope: string;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  hasMore: boolean;
  hasMoreNewer: boolean;
  loadOlderMessages: () => Promise<HistoryPageOutcome>;
  loadNewerMessages: () => Promise<HistoryPageOutcome>;
  cancelMessageSeek: () => void;
  setScrollSuspended: (suspended: boolean) => void;
  lockScroll: () => void;
  scrollPage: (direction: PromptSeekDirection) => void;
}

/** History orchestration only; the scroll controller remains the sole writer. */
export function usePageNavigation({
  scope, scrollContainerRef, hasMore, hasMoreNewer, loadOlderMessages,
  loadNewerMessages, cancelMessageSeek, setScrollSuspended, lockScroll, scrollPage,
}: Options) {
  const scopeRef = useMirrorRef(scope);
  const requestRef = useRef(0);
  const [seek, setSeek] = useState<{
    scope: string; direction: PromptSeekDirection; failed?: boolean;
  } | null>(null);
  const cancel = useCallback(() => {
    requestRef.current += 1;
    setSeek(null);
  }, []);
  useEffect(() => cancel, [scope, cancel]);
  const goPage = useCallback((direction: PromptSeekDirection) => {
    if (seek?.scope === scope && !seek.failed) return;
    cancelMessageSeek();
    setScrollSuspended(false);
    const el = scrollContainerRef.current;
    if (!el) return;
    const atEdge = direction === "previous" ? el.scrollTop <= 1
      : el.scrollHeight - el.scrollTop - el.clientHeight <= 1;
    if (!atEdge || !(direction === "previous" ? hasMore : hasMoreNewer)) {
      scrollPage(direction);
      return;
    }
    const requestId = ++requestRef.current;
    setSeek({ scope, direction });
    lockScroll();
    void (direction === "previous" ? loadOlderMessages() : loadNewerMessages()).then((outcome) => {
      if (requestId !== requestRef.current || scopeRef.current !== scope) return;
      if (outcome !== "loaded") {
        setSeek(outcome === "failed" ? { scope, direction, failed: true } : null);
        return;
      }
      // Existing anchor restoration and virtual measurement settle first.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (requestId !== requestRef.current || scopeRef.current !== scope) return;
        scrollPage(direction);
        setSeek(null);
      }));
    });
  }, [seek, scope, scopeRef, cancelMessageSeek, setScrollSuspended, scrollContainerRef,
    hasMore, hasMoreNewer, scrollPage, lockScroll, loadOlderMessages, loadNewerMessages]);
  return {
    goPage, cancel,
    seeking: seek?.scope === scope && !seek.failed ? seek.direction : null,
    failed: seek?.scope === scope && seek.failed ? seek.direction : null,
  };
}
