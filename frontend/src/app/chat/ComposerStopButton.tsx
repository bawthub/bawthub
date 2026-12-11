"use client";

import React, { useCallback, useEffect, useRef } from "react";
import { Loader2, Square } from "lucide-react";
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
}

/** The composer's Stop. Render it with ``key={selectedBot}`` so a bot switch
 * mounts a fresh button: focus never carries over from another chat, and the
 * settle guard restarts (TASK-2681, see turns/stopGuard.ts). */
export default function ComposerStopButton({
  selectedBot, stopping, turnActive, isTouchDevice, chatOpenedAtRef, onStop,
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
      aria-label={stopping ? "Stopping turn" : "Stop turn"}
      title={stopping ? "Stopping…" : "Stop turn"}
      className={`${isTouchDevice ? "h-11 min-w-11 gap-1.5 px-2.5" : "w-11 h-11"} rounded-xl flex items-center justify-center text-white hover:brightness-110 active:brightness-90 transition-colors flex-shrink-0 stop-btn-glow motion-breathe disabled:cursor-wait`}
    >
      {stopping
        ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin motion-reduce:animate-none drop-shadow-sm" />
        : <Square className="w-4 h-4 fill-current drop-shadow-sm" />}
      {isTouchDevice && turnActive && !stopping && <ActiveTurnTimer selectedBot={selectedBot} compact />}
    </button>
  );
}
