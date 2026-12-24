"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import AnchoredPopover from "@/app/AnchoredPopover";
import { CoreMarkdown } from "@/lib/MarkdownRenderer";

/** Hover dwell before the full prompt opens; short enough to feel direct, long
 *  enough that sweeping the pointer across a wall of cards opens nothing. */
const OPEN_DELAY_MS = 320;
/** Grace period so the pointer can travel from the prompt into the panel. */
const CLOSE_DELAY_MS = 180;

interface PromptHoverPreviewProps {
  prompt: string;
  label: string;
  /** Replaces the cut-short label with the whole one on its own line, while the card is open for a reply. */
  fullLabel?: ReactNode;
  onTaskReference?: (shortId: string) => void;
}

/**
 * The bot card's clamped prompt line, plus a hover panel with the full prompt
 * beside the card at reading size (TASK-1299, TASK-2856). The panel opens
 * only when the line is actually clamped and only for mouse/pen hover: on touch, tapping the card is the
 * reply gesture, so a hover surface would fight it.
 *
 * The panel is portaled (AnchoredPopover), so it escapes the card's
 * `overflow-hidden`. React still bubbles portal events to the card, so the
 * panel stops click/pointer propagation; selecting or clicking text inside it
 * never toggles the card's reply composer.
 */
export default function PromptHoverPreview({ prompt, label, fullLabel, onTaskReference }: PromptHoverPreviewProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  /** The whole bot card: the panel opens beside it, never over it. */
  const cardRef = useRef<HTMLElement | null>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const scheduleOpen = useCallback(
    (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      clearTimer();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const el = textRef.current?.firstElementChild ?? textRef.current;
        // Only open when line-clamp is hiding something.
        if (el && el.scrollHeight > el.clientHeight + 1) {
          cardRef.current = rowRef.current?.closest<HTMLElement>("[data-prompt-card]") ?? rowRef.current;
          setOpen(true);
        }
      }, OPEN_DELAY_MS);
    },
    [clearTimer],
  );

  const scheduleClose = useCallback(() => {
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setOpen(false);
    }, CLOSE_DELAY_MS);
  }, [clearTimer]);

  // The panel sits beside the card, so the pointer crosses the card to reach
  // it: stay open while it's anywhere on the card, close once it leaves.
  useEffect(() => {
    const card = cardRef.current;
    if (!open || !card || card === rowRef.current) return;
    card.addEventListener("pointerenter", clearTimer);
    card.addEventListener("pointerleave", scheduleClose);
    return () => {
      card.removeEventListener("pointerenter", clearTimer);
      card.removeEventListener("pointerleave", scheduleClose);
    };
  }, [open, clearTimer, scheduleClose]);

  const close = useCallback(() => {
    clearTimer();
    setOpen(false);
  }, [clearTimer]);

  const swallow = (event: MouseEvent | PointerEvent) => event.stopPropagation();
  // The card activates on Enter/Space (TimelineEntry). Keep a focused link in
  // the panel from triggering it, without preventDefault (the link still
  // follows). Escape must keep bubbling to AnchoredPopover's document listener.
  const swallowActivationKeys = (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
  };

  return (
    <>
      <div
        ref={rowRef}
        className={`flex px-3 pb-1 pt-1.5 ${fullLabel ? "flex-col gap-1" : "items-baseline gap-2"}`}
        onPointerEnter={scheduleOpen}
        onPointerLeave={open ? undefined : clearTimer}
      >
        {/* A long bot name is cut short so the prompt keeps most of the row. */}
        {fullLabel ? (
          <span className="flex min-w-0 items-center gap-1.5 text-caption font-bold uppercase tracking-[0.12em] text-white/60">{fullLabel}</span>
        ) : (
          <span
            title={label}
            className="max-w-[30%] shrink-0 truncate text-caption font-bold uppercase tracking-[0.12em] text-white/60"
          >
            {label}
          </span>
        )}
        <div ref={textRef} className="min-w-0 flex-1">
          <CoreMarkdown
            content={prompt}
            onTaskReference={onTaskReference}
            className="markdown-body chat-markdown chat-compact line-clamp-2 min-w-0 text-reading font-semibold leading-snug text-white/95 [text-shadow:0_1px_0_rgba(0,0,0,0.35)] [&_p]:m-0 [&_p]:inline"
          />
        </div>
      </div>
      <AnchoredPopover
        open={open}
        onClose={close}
        anchorRef={cardRef}
        direction="side"
        offset={8}
        className="z-[1001]"
      >
        <div
          role="tooltip"
          className="floating-glass-surface floating-prompt-preview w-[min(28rem,calc(100vw-16px))] rounded-2xl border px-5 py-4"
          onPointerEnter={clearTimer}
          onPointerLeave={scheduleClose}
          onPointerDown={swallow}
          onClick={swallow}
          onKeyDown={swallowActivationKeys}
        >
          <div className="mb-2 text-caption font-bold uppercase tracking-[0.14em] text-white/55">
            Full prompt
          </div>
          <CoreMarkdown
            content={prompt}
            onTaskReference={onTaskReference}
            className="markdown-body chat-markdown break-words text-reading leading-relaxed text-white/95 [&_p]:my-2 first:[&_p]:mt-0"
          />
        </div>
      </AnchoredPopover>
    </>
  );
}
