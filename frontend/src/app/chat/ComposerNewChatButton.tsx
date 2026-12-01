"use client";

import React, { useLayoutEffect, useRef, useState } from "react";
import { CalendarClock, ImagePlus, Loader2, Plus } from "lucide-react";
import AnchoredPopover from "../AnchoredPopover";

interface ComposerNewChatButtonProps {
  onNewChat: () => void;
  onAttachImages: () => void;
  /** TASK-2616: the hold menu also schedules the draft. */
  onSchedulePrompt?: () => void;
  pending?: boolean;
  disabled?: boolean;
}

function ComposerNewChatButton({
  onNewChat,
  onAttachImages,
  onSchedulePrompt,
  pending = false,
  disabled = false,
}: ComposerNewChatButtonProps): React.ReactElement {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressStart = useRef<{ x: number; y: number } | null>(null);
  const held = useRef(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const blocked = pending || disabled;
  if (blocked && attachOpen) setAttachOpen(false);
  const blockedRef = useRef(blocked);
  useLayoutEffect(() => {
    blockedRef.current = blocked;
    if (blocked) {
      if (holdTimer.current !== null) clearTimeout(holdTimer.current);
      holdTimer.current = null;
      pressStart.current = null;
    }
  }, [blocked]);

  const cancelHold = () => {
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    pressStart.current = null;
  };

  useLayoutEffect(() => {
    const button = anchorRef.current;
    if (!button) return;
    let touchStart: { x: number; y: number } | null = null;
    let moved = false;
    // React's delegated touch listeners are passive. Cancel the native gesture
    // here, before Android can select nearby text even outside this button.
    const onTouchStart = (event: TouchEvent) => {
      if (blockedRef.current || event.touches.length !== 1) {
        touchStart = null;
        cancelHold();
        return;
      }
      event.preventDefault();
      const touch = event.touches[0];
      touchStart = { x: touch.clientX, y: touch.clientY };
      moved = false;
    };
    const onTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (touchStart && touch && Math.hypot(
        touch.clientX - touchStart.x, touch.clientY - touchStart.y,
      ) > 10) {
        moved = true;
        cancelHold();
      }
    };
    const onTouchEnd = (event: TouchEvent) => {
      // touchstart cancellation suppresses the browser's compatibility click.
      // Restore short-tap activation only; a hold must never create a chat.
      if (touchStart) {
        event.preventDefault();
        if (!blockedRef.current && !moved && !held.current) button.click();
      }
      touchStart = null;
      held.current = false;
    };
    const onTouchCancel = () => { touchStart = null; held.current = false; cancelHold(); };
    button.addEventListener("touchstart", onTouchStart, { passive: false });
    button.addEventListener("touchmove", onTouchMove, { passive: true });
    button.addEventListener("touchend", onTouchEnd, { passive: false });
    button.addEventListener("touchcancel", onTouchCancel);
    return () => {
      button.removeEventListener("touchstart", onTouchStart);
      button.removeEventListener("touchmove", onTouchMove);
      button.removeEventListener("touchend", onTouchEnd);
      button.removeEventListener("touchcancel", onTouchCancel);
      if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    };
  }, []);

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={(event) => {
          if (blockedRef.current) return;
          if (held.current) {
            event.preventDefault();
            held.current = false;
            return;
          }
          onNewChat();
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          if (blockedRef.current) return;
          if (pressStart.current || held.current) return;
          // With more than one item, right-click opens the menu too.
          if (onSchedulePrompt) { setAttachOpen(true); return; }
          setAttachOpen(false);
          onAttachImages();
        }}
        onPointerDown={(event) => {
          if (blockedRef.current) return;
          if (event.button !== 0) {
            held.current = false;
            return;
          }
          cancelHold();
          held.current = false;
          pressStart.current = { x: event.clientX, y: event.clientY };
          holdTimer.current = setTimeout(() => {
            holdTimer.current = null;
            held.current = true;
            try { navigator.vibrate?.(10); } catch { /* Unsupported devices stay silent. */ }
            // Like the bot sidebar: show the action WHILE the finger is down.
            // iOS may cancel pointerup on a hold, and a delayed file-input click
            // has no user activation. The menu gives the picker a fresh tap.
            setAttachOpen(true);
          }, 500);
        }}
        onPointerMove={(event) => {
          if (pressStart.current && Math.hypot(
            event.clientX - pressStart.current.x,
            event.clientY - pressStart.current.y,
          ) > 10) cancelHold();
        }}
        onPointerUp={cancelHold}
        onPointerCancel={cancelHold}
        onMouseDown={(event) => event.preventDefault()}
        disabled={blocked}
        aria-busy={pending}
        aria-label={pending ? "Starting new chat" : "New chat; hold to attach images"}
        aria-expanded={attachOpen}
        title={pending ? "Starting new chat…" : onSchedulePrompt ? "New chat · hold or right-click to attach images or schedule" : "New chat · hold to attach images"}
        className={`touch-none select-none flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg border border-white/15 text-white/85 transition-[background-color,transform] duration-150 active:scale-95 active:bg-sky-400/25 motion-reduce:transition-none hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 disabled:opacity-30 disabled:cursor-not-allowed ${pending ? "disabled:cursor-wait" : ""} ${attachOpen ? "bg-sky-400/20" : "bg-white/10"}`}
        style={{ WebkitTouchCallout: "none", WebkitUserSelect: "none" }}
      >
        {pending
          ? <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin motion-reduce:animate-none" />
          : <Plus className="h-4.5 w-4.5" />}
      </button>
      <AnchoredPopover
        open={attachOpen}
        onClose={() => setAttachOpen(false)}
        anchorRef={anchorRef}
        direction="above"
        align="right"
        shieldOutsideClicks
        offset={8}
        className="floating-glass-surface select-none [-webkit-touch-callout:none] z-[100] w-44 rounded-xl border p-1"
      >
        <button
          type="button"
          onClick={() => { setAttachOpen(false); onAttachImages(); }}
          onContextMenu={(event) => event.preventDefault()}
          className="touch-manipulation select-none flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-body text-white/90 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300"
        >
          <ImagePlus className="h-4 w-4 text-sky-300" />
          Attach images
        </button>
        {onSchedulePrompt && (
          <button
            type="button"
            onClick={() => { setAttachOpen(false); onSchedulePrompt(); }}
            onContextMenu={(event) => event.preventDefault()}
            title="Create a schedule from the draft text without sending or clearing it"
            className="touch-manipulation select-none flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-body text-white/90 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300"
          >
            <CalendarClock className="h-4 w-4 text-sky-300" />
            Schedule prompt
          </button>
        )}
      </AnchoredPopover>
    </>
  );
}

export default React.memo(ComposerNewChatButton);
