"use client";

import React, { useCallback, useEffect, useRef } from "react";
import { Loader2 } from "lucide-react";
import ActiveTurnTimer from "./ActiveTurnTimer";
import { useMotionVisibility } from "@/lib/motion";
import { isSettledStopPress, stopPressProvenance } from "./turns/stopGuard";
import { onAppResync } from "./stream/appResync";
import type { StopProvenance } from "./turns/stopTurn";
import { LANE_NAME, type ChatLane } from "./sideChat/lanes";

interface ComposerStopButtonProps {
  selectedBot: string;
  stopping: boolean;
  turnActive: boolean;
  /** When this bot's chat opened in the composer (performance.now()). */
  chatOpenedAtRef: React.RefObject<number | null>;
  onStop: (provenance: StopProvenance) => void | Promise<void>;
  /** TASK-3888: the chat this Stop belongs to, while a side chat is open. */
  lane?: ChatLane;
}

/** The composer's Stop. Render it with ``key={selectedBot}`` so a bot switch
 * mounts a fresh button: focus never carries over from another chat, and the
 * settle guard restarts (TASK-2681, see turns/stopGuard.ts). */
export default function ComposerStopButton({
  selectedBot, stopping, turnActive, chatOpenedAtRef, onStop, lane,
}: ComposerStopButtonProps): React.ReactElement {
  const stopLabel = lane ? `Stop ${LANE_NAME[lane]} reply` : "Stop turn";
  const motionRef = useMotionVisibility<HTMLButtonElement>();
  const shownAtRef = useRef<number | null>(null);
  const resumedAtRef = useRef<number | null>(null);
  // When the button last appeared or moved; the settle guard counts from here.
  const settledFromRef = useRef<number | null>(null);
  useEffect(() => {
    const now = performance.now();
    shownAtRef.current = now;
    settledFromRef.current = now;
    // Waking the app already on this chat, or an unfold/rotation relayout,
    // puts Stop under a finger that was aiming elsewhere just like a fresh
    // appearance does. app:resync is the sanctioned wake/reconnect signal.
    const stopResync = onAppResync(() => {
      const at = performance.now();
      resumedAtRef.current = at;
      settledFromRef.current = at;
    });
    const onResize = () => { settledFromRef.current = performance.now(); };
    window.addEventListener("resize", onResize);
    return () => {
      stopResync();
      window.removeEventListener("resize", onResize);
    };
  }, []);

  const handleClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    const now = performance.now();
    if (!isSettledStopPress(settledFromRef.current, now)) return;
    const native = event.nativeEvent as MouseEvent & { pointerType?: string };
    void onStop(stopPressProvenance(native, {
      now, chatOpenedAt: chatOpenedAtRef.current, shownAt: shownAtRef.current, resumedAt: resumedAtRef.current,
    }));
  }, [chatOpenedAtRef, onStop]);

  return (
    <button
      ref={motionRef}
      type="button"
      onClick={handleClick}
      disabled={stopping}
      aria-busy={stopping}
      aria-label={stopping ? "Stopping turn" : stopLabel}
      title={stopping ? "Stopping…" : stopLabel}
      // TASK-3130/3169/3227: red-outlined, in the row's middle slot: the
      // square, the word Stop where the row has room, then the whole turn's
      // run timer (the status chip times only its current status). It only
      // stops the turn; audio has its own Stop audio button.
      className={`touch-manipulation inline-flex h-7 min-w-[30px] justify-center shrink items-center after:w-0.5 after:shrink-[9999] after:content-[''] @[40rem]/composer:after:hidden overflow-hidden rounded-lg border border-red-400/40 px-1 @[40rem]/composer:shrink-0 text-caption text-red-200 transition-colors hover:bg-red-400/10 active:bg-red-400/20 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-wait @[40rem]/composer:px-[11px]`}
    >
      {/* The square, then what fits after it: with no room, the timer wraps to a
          second line that is clipped, so a full call row never overflows (TASK-3614).
          The ::after gives way first, so sub-pixel shrinking never clips a timer that fits. */}
      <span className="flex h-7 min-w-0 flex-wrap content-start items-center justify-center gap-x-0.5 overflow-hidden @[22rem]/composer:gap-x-1 @[40rem]/composer:gap-x-[7px] [&>*]:h-7 [&>*]:inline-flex [&>*]:items-center">
      <span>{stopping
        ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
        : <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-[2px] bg-red-400" />}</span>
      {/* The word is what reads as Stop; it shows wherever the row has room
          (44rem+, which includes the default desktop column), and the timer
          after it is secondary. */}
      <span aria-hidden="true" className="!hidden font-medium @[44rem]/composer:!inline-flex">Stop</span>
      {turnActive && !stopping && (
        <span className="text-red-200/60"><ActiveTurnTimer selectedBot={selectedBot} lane={lane} /></span>
      )}
      </span>
    </button>
  );
}
