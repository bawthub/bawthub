"use client";

/**
 * Composer Stop-voice button (TASK-1702): rendered only while this bot's voice
 * is playing, from either the streaming turn voice or a bubble read-aloud;
 * stops both. Otherwise voice takes no composer space.
 */

import { Square } from "lucide-react";
import { stopVoice, useVoicePlaybackStore, useVoicePlaying } from "./voicePlaybackStore";

export function VoiceStopControl({ playing, onStop }: { playing: boolean; onStop: () => void }) {
  if (!playing) return null;
  return (
    <button
      type="button"
      onClick={onStop}
      onMouseDown={(e) => e.preventDefault()}
      title="Stop voice"
      aria-label="Stop voice"
      className="w-11 h-11 flex-shrink-0 rounded-lg border border-cyan-400/40 bg-cyan-500/15 text-cyan-200 flex items-center justify-center transition-colors active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70"
    >
      <Square aria-hidden="true" className="w-4.5 h-4.5 fill-current" strokeWidth={1.5} />
    </button>
  );
}

export default function VoiceStopButton({ selectedBot }: { selectedBot: string }) {
  const playing = useVoicePlaying(selectedBot);
  return (
    <VoiceStopControl
      playing={playing}
      onStop={() => stopVoice(useVoicePlaybackStore.getState(), selectedBot)}
    />
  );
}
