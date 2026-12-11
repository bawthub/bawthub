"use client";

import React, { useState } from "react";
import { CalendarClock, Image, Loader2, Paperclip, Plus } from "lucide-react";
import AnchoredPopover from "../AnchoredPopover";
import { useHoldPress } from "./useHoldPress";

interface ComposerNewChatButtonProps {
  onNewChat: () => void;
  onAttachImages: () => void;
  /** Touch only: image/video-only picker, so Android opens its photo picker. */
  onAttachPhotos?: () => void;
  /** TASK-2616: the hold menu also schedules the draft. */
  onSchedulePrompt?: () => void;
  pending?: boolean;
  disabled?: boolean;
}

function ComposerNewChatButton({
  onNewChat,
  onAttachImages,
  onAttachPhotos,
  onSchedulePrompt,
  pending = false,
  disabled = false,
}: ComposerNewChatButtonProps): React.ReactElement {
  const [attachOpen, setAttachOpen] = useState(false);
  const blocked = pending || disabled;
  if (blocked && attachOpen) setAttachOpen(false);
  const { ref: anchorRef, isBlocked, isPressing, consumeHold, handlers } =
    useHoldPress<HTMLButtonElement>({ blocked, onHold: () => setAttachOpen(true) });

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={(event) => {
          if (isBlocked()) return;
          if (consumeHold(event)) return;
          onNewChat();
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          if (isBlocked()) return;
          if (isPressing()) return;
          // With more than one item, right-click opens the menu too.
          if (onSchedulePrompt || onAttachPhotos) { setAttachOpen(true); return; }
          setAttachOpen(false);
          onAttachImages();
        }}
        {...handlers}
        disabled={blocked}
        aria-busy={pending}
        aria-label={pending ? "Starting new chat" : "New chat; hold to attach images"}
        aria-expanded={attachOpen}
        title={pending ? "Starting new chat…" : onSchedulePrompt ? "New chat · hold or right-click to attach images or schedule" : "New chat · hold to attach images"}
        className={`touch-none select-none flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg border border-white/15 text-white/85 transition-[background-color,transform] duration-150 active:scale-95 active:bg-sky-400/25 motion-reduce:transition-none hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 disabled:opacity-30 disabled:cursor-not-allowed ${pending ? "disabled:cursor-wait" : ""} ${attachOpen ? "bg-sky-400/20" : "bg-white/10"}`}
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
          <Paperclip className="h-4 w-4 text-sky-300" />
          Attach files
        </button>
        {onAttachPhotos && (
          <button
            type="button"
            onClick={() => { setAttachOpen(false); onAttachPhotos(); }}
            onContextMenu={(event) => event.preventDefault()}
            className="touch-manipulation select-none flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-body text-white/90 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300"
          >
            <Image className="h-4 w-4 text-sky-300" />
            Photos
          </button>
        )}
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
