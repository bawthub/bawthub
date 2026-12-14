"use client";

/**
 * Composer Stop audio button (TASK-1702, TASK-3169): rendered only while this
 * bot's audio is playing (streaming turn voice, bubble read-aloud, or in a call
 * the bot's spoken reply). It only stops audio; it never aborts the turn.
 * Speaker icon at rest; hover or keyboard focus swaps it for a stop square.
 */

import { useEffect, useRef } from "react";
import { Square, Volume2 } from "lucide-react";
import { isSettledStopPress } from "../turns/stopGuard";
import { onAppResync } from "../stream/appResync";
import { stopVoice, useVoicePlaybackStore, useVoicePlaying } from "./voicePlaybackStore";

/**
 * TASK-3169 fix: Stop audio appears mid-turn and slides into the red Stop's
 * slot when the turn ends, so a tap aimed at whatever sat there a moment ago
 * landed on it and silenced the reply with a stop frame nobody meant. Like
 * Stop turn (TASK-2681), a press only counts once the button has sat still for
 * STOP_SETTLE_MS since it appeared, moved (`layoutKey` changed), the app woke
 * or the window resized.
 */
export function VoiceStopControl({ playing, onStop, layoutKey }: { playing: boolean; onStop: () => void; layoutKey?: unknown }) {
  if (!playing) return null;
  return <SettledVoiceStop onStop={onStop} layoutKey={layoutKey} />;
}

function SettledVoiceStop({ onStop, layoutKey }: { onStop: () => void; layoutKey?: unknown }) {
  const settledFromRef = useRef<number | null>(null);
  useEffect(() => {
    settledFromRef.current = performance.now();
  }, [layoutKey]);
  useEffect(() => {
    const unsettle = () => { settledFromRef.current = performance.now(); };
    const stopResync = onAppResync(unsettle);
    window.addEventListener("resize", unsettle);
    return () => {
      stopResync();
      window.removeEventListener("resize", unsettle);
    };
  }, []);
  return (
    <button
      type="button"
      onClick={() => {
        if (isSettledStopPress(settledFromRef.current, performance.now())) onStop();
      }}
      onMouseDown={(e) => e.preventDefault()}
      title="Stop audio"
      aria-label="Stop audio"
      className="group touch-manipulation h-7 w-7 flex-shrink-0 rounded-lg border border-cyan-400/40 bg-cyan-500/15 text-cyan-200 flex items-center justify-center transition-colors hover:bg-cyan-500/25 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70"
    >
      <Volume2 aria-hidden="true" className="h-4 w-4 group-hover:hidden group-focus-visible:hidden" strokeWidth={1.75} />
      <Square aria-hidden="true" className="hidden h-3.5 w-3.5 fill-current group-hover:block group-focus-visible:block" strokeWidth={1.5} />
    </button>
  );
}

export default function VoiceStopButton({ selectedBot }: { selectedBot: string }) {
  const playing = useVoicePlaying(selectedBot);
  return <VoiceStopControl playing={playing} onStop={() => stopVoice(useVoicePlaybackStore.getState(), selectedBot)} />;
}
