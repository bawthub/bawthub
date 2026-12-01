import { useCallback, useLayoutEffect, useRef } from "react";
import { useChatNavigationModePreference } from "./navigationModePref";
import { usePageNavigation } from "./usePageNavigation";
import { usePromptNavigation } from "./usePromptNavigation";
import type { ChatNavigationMode } from "./ChatNavigatorBar";
import type { useChatScrollLock } from "./useChatScrollLock";

type Options = Parameters<typeof usePromptNavigation>[0] & {
  scrollLock: Pick<ReturnType<typeof useChatScrollLock>, "scrollPage" | "setScrollSuspended" | "lock">;
  followLatest: () => void;
  isScrollLocked: boolean;
};

/** Shared intent owner for Pages, Messages, Prompts, Turns and follow navigation. */
export function useChatNavigation(options: Options) {
  // TASK-2488: the step size is an account preference shared across chats.
  const { mode, setMode, ready: modeReady } = useChatNavigationModePreference();
  const messages = usePromptNavigation({
    ...options,
    filter: mode === "page" ? "messages" : mode,
  });
  const { scrollLock, followLatest, isScrollLocked } = options;
  const { cancelSeek: cancelMessageSeek } = messages;
  const { setScrollSuspended, lock: lockScroll } = scrollLock;
  const pages = usePageNavigation({
    ...options,
    scope: JSON.stringify([options.botId, options.sessionId, mode]),
    scrollPage: scrollLock.scrollPage,
    cancelMessageSeek, setScrollSuspended, lockScroll,
  });
  const { cancel: cancelPageSeek } = pages;
  // The mode is shared, so it can change from another pane or tab without this
  // pane's changeMode running. Any effective change supersedes this pane's
  // in-flight seeks (Messages and Pages share one message filter, so its scope
  // alone would not) before a pending load can land on the old intent.
  const modeRef = useRef(mode);
  useLayoutEffect(() => {
    if (modeRef.current === mode) return;
    modeRef.current = mode;
    cancelPageSeek();
    cancelMessageSeek();
    setScrollSuspended(false);
    if (isScrollLocked) lockScroll();
  }, [mode, cancelPageSeek, cancelMessageSeek, setScrollSuspended, isScrollLocked, lockScroll]);
  const followLatestNow = useCallback(() => {
    cancelPageSeek();
    cancelMessageSeek();
    setScrollSuspended(false);
    followLatest();
  }, [cancelPageSeek, cancelMessageSeek, setScrollSuspended, followLatest]);
  const changeMode = useCallback((nextMode: ChatNavigationMode) => {
    cancelPageSeek();
    cancelMessageSeek();
    setScrollSuspended(false);
    if (isScrollLocked) lockScroll();
    setMode(nextMode);
  }, [cancelPageSeek, cancelMessageSeek, setScrollSuspended, isScrollLocked, lockScroll, setMode]);
  return {
    ...messages, mode, modeReady, changeMode, followLatestNow,
    goPage: pages.goPage, pageSeeking: pages.seeking, pageFailed: pages.failed,
  };
}
