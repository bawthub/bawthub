"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useChatStore, type Message } from "../useChatStore";
import {
  PromptSeekOwner,
  isNavigationTarget,
  seekPrompt,
  type HistoryPageOutcome,
  type MessageNavigationFilter,
  type PromptSeekDirection,
} from "./promptSeek";

export interface PromptJumpRequest {
  requestId: number;
  messageId: string;
}

interface UsePromptNavigationOptions {
  botId: string;
  sessionId?: string | null;
  filter?: MessageNavigationFilter;
  messages: Message[];
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  /** Older history exists beyond the loaded window. */
  hasMore: boolean;
  /** Newer history exists beyond a windowed (jumped-to) view. */
  hasMoreNewer: boolean;
  /** The shared history pager (history/useHistoryPagination.ts). */
  loadOlderMessages: () => Promise<HistoryPageOutcome>;
  loadNewerMessages: () => Promise<HistoryPageOutcome>;
  /** Called right before a jump is requested (ChatUI suspends the scroll lock). */
  onBeforeJump?: () => void;
}

interface UserPromptTarget {
  messageId: string;
  messageIndex: number;
}

function findClosestVisibleMessageIndex(
  container: HTMLDivElement,
  messageIndexById: Map<string, number>,
): number | null {
  const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-msg-id]"));
  if (rows.length === 0) return null;

  const containerRect = container.getBoundingClientRect();
  const containerMid = (containerRect.top + containerRect.bottom) / 2;
  let bestIndex: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const row of rows) {
    const messageId = row.dataset.msgId;
    if (!messageId) continue;
    const messageIndex = messageIndexById.get(messageId);
    if (messageIndex == null) continue;

    const rowRect = row.getBoundingClientRect();
    if (rowRect.bottom < containerRect.top || rowRect.top > containerRect.bottom) {
      continue;
    }

    const rowMid = (rowRect.top + rowRect.bottom) / 2;
    const distance = Math.abs(rowMid - containerMid);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = messageIndex;
    }
  }

  return bestIndex;
}

function findPreviousPromptTarget(
  prompts: UserPromptTarget[],
  currentMessageIndex: number | null,
): UserPromptTarget | null {
  if (prompts.length === 0 || currentMessageIndex == null) return null;
  for (let i = prompts.length - 1; i >= 0; i -= 1) {
    const prompt = prompts[i];
    if (prompt.messageIndex < currentMessageIndex) return prompt;
  }
  return null;
}

function findNextPromptTarget(
  prompts: UserPromptTarget[],
  currentMessageIndex: number | null,
): UserPromptTarget | null {
  if (prompts.length === 0 || currentMessageIndex == null) return null;
  for (const prompt of prompts) {
    if (prompt.messageIndex > currentMessageIndex) return prompt;
  }
  return null;
}

export function usePromptNavigation({
  botId,
  sessionId,
  filter = "prompts",
  messages,
  scrollContainerRef,
  hasMore,
  hasMoreNewer,
  loadOlderMessages,
  loadNewerMessages,
  onBeforeJump,
}: UsePromptNavigationOptions) {
  const scopeKey = JSON.stringify([botId, sessionId ?? null, filter]);
  const userPrompts = useMemo<UserPromptTarget[]>(() => (
    messages.flatMap((message, index) => (
      isNavigationTarget(message, filter) && message.id
        ? [{ messageId: message.id, messageIndex: index }]
        : []
    ))
  ), [messages, filter]);

  const messageIndexById = useMemo(() => {
    const next = new Map<string, number>();
    messages.forEach((message, index) => {
      if (message.id) next.set(message.id, index);
    });
    return next;
  }, [messages]);

  const [currentMessageIndex, setCurrentMessageIndex] = useState<number | null>(
    messages.length > 0 ? messages.length - 1 : null,
  );
  const [pageBounds, setPageBounds] = useState({ previous: false, next: false });
  const [request, setRequest] = useState<(PromptJumpRequest & { scopeKey: string }) | null>(null);
  const requestSeqRef = useRef(0);

  const recomputeCurrentMessageIndex = useCallback(() => {
    const fallback = messages.length > 0 ? messages.length - 1 : null;
    const container = scrollContainerRef.current;
    if (!container) {
      setCurrentMessageIndex(fallback);
      return;
    }
    const previous = container.scrollTop > 1;
    const next = container.scrollHeight - container.scrollTop - container.clientHeight > 1;
    setPageBounds((current) => current.previous === previous && current.next === next
      ? current : { previous, next });
    const visibleIndex = findClosestVisibleMessageIndex(container, messageIndexById);
    setCurrentMessageIndex(visibleIndex ?? fallback);
  }, [messages.length, messageIndexById, scrollContainerRef]);

  useEffect(() => {
    recomputeCurrentMessageIndex();
  }, [recomputeCurrentMessageIndex]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    let rafId = 0;
    const scheduleRecompute = () => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        recomputeCurrentMessageIndex();
      });
    };

    container.addEventListener("scroll", scheduleRecompute, { passive: true });
    window.addEventListener("resize", scheduleRecompute);
    scheduleRecompute();

    return () => {
      container.removeEventListener("scroll", scheduleRecompute);
      window.removeEventListener("resize", scheduleRecompute);
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
    };
  }, [recomputeCurrentMessageIndex, scrollContainerRef]);

  const previousPromptTarget = useMemo(
    () => findPreviousPromptTarget(userPrompts, currentMessageIndex),
    [userPrompts, currentMessageIndex],
  );
  const nextPromptTarget = useMemo(
    () => findNextPromptTarget(userPrompts, currentMessageIndex),
    [userPrompts, currentMessageIndex],
  );

  const requestJump = useCallback((messageId: string) => {
    const index = useChatStore.getState().getBotState(botId).messages
      .findIndex((message) => message.id === messageId);
    if (index < 0) return;
    onBeforeJump?.();
    requestSeqRef.current += 1;
    setRequest({ requestId: requestSeqRef.current, messageId, scopeKey });
    setCurrentMessageIndex(index);
  }, [botId, onBeforeJump, scopeKey]);

  // Beyond-the-window seek (TASK-1635): one seek at a time; presses while one
  // runs coalesce into it. A window change (bot/thread) orphans the result.
  // State is keyed by bot so a switch drops it without an effect.
  type SeekState = { scopeKey: string; direction: PromptSeekDirection } | null;
  const [seekState, setSeekState] = useState<SeekState>(null);
  const [failState, setFailState] = useState<SeekState>(null);
  const seeking = seekState?.scopeKey === scopeKey ? seekState.direction : null;
  const failed = failState?.scopeKey === scopeKey ? failState.direction : null;

  const [owner] = useState(() => new PromptSeekOwner());
  const cancelSeek = useCallback(() => {
    owner.cancel();
    setSeekState(null);
    setRequest(null);
  }, [owner]);
  useEffect(() => cancelSeek, [scopeKey, cancelSeek]);

  const go = useCallback((direction: PromptSeekDirection) => {
    if (seeking === direction) return; // repeat press coalesces into the running seek
    const local = direction === "previous" ? previousPromptTarget : nextPromptTarget;
    if (local) {
      cancelSeek();
      setFailState(null);
      requestJump(local.messageId);
      return;
    }
    if (!(direction === "previous" ? hasMore : hasMoreNewer)) return;
    const from = messages[currentMessageIndex ?? (direction === "previous" ? 0 : messages.length - 1)];
    if (!from?.id) return;
    const seek = owner.begin(direction);
    if (!seek) return;
    setSeekState({ scopeKey, direction });
    setFailState(null);
    void seekPrompt({
      getMessages: () => useChatStore.getState().getBotState(botId).messages,
      hasMorePages: (d) => {
        const state = useChatStore.getState().getBotState(botId);
        return d === "previous" ? state.hasMore : state.hasMoreNewer;
      },
      loadPage: (d) => (d === "previous" ? loadOlderMessages() : loadNewerMessages()),
    }, from.id, direction, undefined, filter).then((result) => {
      if (!seek.isCurrent()) return; // superseded by newer intent or a bot switch
      seek.finish();
      setSeekState(null);
      if (result.kind === "found") requestJump(result.messageId);
      else if (result.kind === "failed") setFailState({ scopeKey, direction });
    });
  }, [botId, cancelSeek, currentMessageIndex, hasMore, hasMoreNewer, loadNewerMessages, loadOlderMessages,
    messages, nextPromptTarget, owner, previousPromptTarget, requestJump, seeking, filter, scopeKey]);

  const goPrevious = useCallback(() => go("previous"), [go]);
  const goNext = useCallback(() => go("next"), [go]);

  const clearPromptJumpRequest = useCallback(() => {
    setRequest(null);
  }, []);

  return {
    promptCount: userPrompts.length,
    canGoPrevious: previousPromptTarget !== null || hasMore,
    canGoNext: nextPromptTarget !== null || hasMoreNewer,
    canPagePrevious: pageBounds.previous || hasMore,
    canPageNext: pageBounds.next || hasMoreNewer,
    /** Direction whose seek is paging history right now, if any. */
    seekingDirection: seeking,
    /** Supersede any running seek (e.g. follow-latest took over the view). */
    cancelSeek,
    /** Direction whose last seek hit a page-load failure (press retries). */
    failedDirection: failed,
    goPrevious,
    goNext,
    promptJumpRequest: request?.scopeKey === scopeKey ? request : null,
    clearPromptJumpRequest,
  };
}
