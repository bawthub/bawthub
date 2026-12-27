/**
 * On-screen-keyboard viewport tracking — owns the `keyboardInset` state
 * derived from `window.visualViewport`, re-follows the transcript bottom
 * when the keyboard opens, and reclaims the nav gap on touch devices via
 * a direct DOM listener (no React state, so restore is synchronous).
 *
 * Extracted verbatim from ChatUI.tsx (TASK-193 phase 2).
 *
 * NOTE: This hook does NOT size the bot rail. The rail is global furniture
 * rendered by AppMainNav, and (in useShellMetrics) its keyboard-aware height cap
 * (`--app-bot-rail-max`) is owned there — the single place that runs on every
 * route, not just chat. Earlier this hook computed that var too, giving the
 * rail two competing owners that drifted apart and regressed on non-chat
 * pages whenever one was tweaked. Keyboard math lives in exactly one place now.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import type { ChatScrollSnapshot } from "./useChatScrollLock";
import { installSubmitViewportTrace } from "./submitViewportTrace";
import { readVisibleViewport, type VisibleViewport } from "@/lib/ui/visibleViewport";

const KEYBOARD_OPEN_THRESHOLD = 100;

function getKeyboardHeight(visible: VisibleViewport | null): number {
  if (!visible) return 0;
  return Math.max(0, Math.round(visible.innerHeight - visible.height - visible.offsetTop));
}


export interface UseKeyboardInsetArgs {
  /** Whether the composer textarea currently has focus (React state). */
  isComposerFocused: boolean;
  /** The composer textarea — used as a focus fallback check. */
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Scroll-lock's followBottom (structural subset — only `settle` is used). */
  followBottom: (options?: { settle?: boolean }) => void;
  /** Scroll-lock's snapshot ref — read inside effects only. */
  scrollSnapshotRef: RefObject<ChatScrollSnapshot>;
  /** From useTouchDevice — gates the nav-gap reclaim listener. */
  isTouchDevice: boolean;
}

export function useKeyboardInset({
  isComposerFocused,
  textareaRef,
  followBottom,
  scrollSnapshotRef,
  isTouchDevice,
}: UseKeyboardInsetArgs): number {
  useEffect(() => installSubmitViewportTrace(textareaRef.current), [textareaRef]);
  const [keyboardInset, setKeyboardInset] = useState(0);
  // Kept fresh for message limit calculations; layout handles the actual
  // container sizing via visualViewport.
  const viewportHeightRef = useRef<number>(typeof window !== "undefined" ? window.innerHeight : 900);

  useEffect(() => {
    const update = () => {
      const visible = readVisibleViewport();
      viewportHeightRef.current = Math.round(visible ? visible.height : window.innerHeight);
      const nextInset = getKeyboardHeight(visible);
      setKeyboardInset(nextInset);

      if (
        nextInset > 0 ||
        isComposerFocused ||
        document.activeElement === textareaRef.current
      ) {
        requestAnimationFrame(() => {
          followBottom({ settle: true });
        });
      }
    };
    update();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [isComposerFocused, followBottom, textareaRef]);

  // After the container height shrinks for the keyboard, scroll to bottom again
  // once the layout has reflowed so the input bar is visible.
  useEffect(() => {
    if (keyboardInset > 0 && scrollSnapshotRef.current.mode === "following") {
      // Double-rAF to wait for layout reflow after height change
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          followBottom({ settle: true });
        });
      });
    }
  }, [keyboardInset, followBottom, scrollSnapshotRef]);

  // Reclaim nav gap when keyboard opens — direct DOM listener, no React state.
  // Fires synchronously on every visualViewport resize so restore is immediate.
  useEffect(() => {
    if (!isTouchDevice) return;
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const update = () => {
      const kbH = getKeyboardHeight(readVisibleViewport());
      if (kbH > KEYBOARD_OPEN_THRESHOLD) {
        root.style.setProperty("--app-content-top-inset", "0px");
      } else {
        const navH = root.style.getPropertyValue("--app-nav-height") || "56px";
        root.style.setProperty("--app-content-top-inset", navH);
      }
    };
    vv.addEventListener("resize", update);
    return () => {
      vv.removeEventListener("resize", update);
      // On cleanup, always restore
      const navH = root.style.getPropertyValue("--app-nav-height") || "56px";
      root.style.setProperty("--app-content-top-inset", navH);
    };
  }, [isTouchDevice]);

  return keyboardInset;
}
