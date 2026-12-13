"use client";

import React, { useCallback, useEffect, useRef } from "react";
import { Loader2 } from "lucide-react";
import ActiveTurnTimer from "./ActiveTurnTimer";
import { useMotionVisibility } from "@/lib/motion";
import { isSettledStopPress, stopPressProvenance } from "./turns/stopGuard";
import { onAppResync } from "./stream/appResync";
import type { StopProvenance } from "./turns/stopTurn";

interface ComposerStopButtonProps {
  selectedBot: string;
  stopping: boolean;
  turnActive: boolean;
  isTouchDevice: boolean;
  /** When this bot's chat opened in the composer (performance.now()). */
  chatOpenedAtRef: React.RefObject<number | null>;
  onStop: (provenance: StopProvenance) => void | Promise<void>;
  /** No run, only read-aloud playing: Stop silences it (no timer). */
  voiceOnly?: boolean;
}

/** The composer's Stop. Render it with ``key={selectedBot}`` so a bot switch
 * mounts a fresh button: focus never carries over from another chat, and the
 * settle guard restarts (TASK-2681, see turns/stopGuard.ts). */
export default function ComposerStopButton({
  selectedBot, stopping, turnActive, isTouchDevice, chatOpenedAtRef, onStop, voiceOnly = false,
}: ComposerStopButtonProps): React.ReactElement {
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
      aria-label={stopping ? "Stopping turn" : voiceOnly ? "Stop voice" : "Stop turn"}
      title={stopping ? "Stopping…" : voiceOnly ? "Stop voice" : "Stop turn"}
      // TASK-3130: red-outlined, in the row's middle slot. Phones show the
      // square and the run timer; desktop reads "Stop · 0:42".
      className={`touch-manipulation inline-flex h-7 min-w-[30px] justify-center shrink-0 items-center gap-1 rounded-lg border border-red-400/40 px-1.5 text-caption text-red-200 transition-colors hover:bg-red-400/10 active:bg-red-400/20 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-wait @[40rem]/composer:gap-[7px] @[40rem]/composer:px-[11px]`}
    >
      {stopping
        ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
        : <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-[2px] bg-red-400" />}
      {!isTouchDevice && <span className="hidden @[40rem]/composer:inline">{stopping ? "Stopping" : "Stop"}</span>}
      {turnActive && !stopping && !voiceOnly && (
        <ActiveTurnTimer selectedBot={selectedBot} bare prefix={isTouchDevice ? "" : "· "} prefixClassName="hidden @[40rem]/composer:inline" />
      )}
    </button>
  );
}
