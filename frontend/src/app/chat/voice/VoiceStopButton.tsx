"use client";

/**
 * Composer Stop audio button (TASK-1702, TASK-3169): rendered only while this
 * bot's audio is playing (streaming turn voice, bubble read-aloud, or in a call
 * the bot's spoken reply). It only stops audio; it never aborts the turn.
 * TASK-3562: a play icon while a reply plays; hover or keyboard focus swaps it
 * for a stop square. Touch screens have no hover, so they show stop throughout,
 * and so does a paused reply: play is what its own button offers (TASK-4196).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Play, Square, Volume2, VolumeX } from "lucide-react";
import AnchoredPopover from "@/lib/ui/AnchoredPopover";
import { VolumeSlider } from "./VolumeSlider";
import { useSecondaryPress } from "./useSecondaryPress";
import { isSettledStopPress } from "../turns/stopGuard";
import { onAppResync } from "@/lib/appResync";
import { stopVoice, useVoicePlaybackStore, useVoicePlaying } from "./voicePlaybackStore";
import { useSpeakerMuteStore, useSpeakerMuted } from "@/lib/speakerMute";
import { useChatVoicePrefs } from "./useChatVoicePrefs";
import { engagedReply, replyPhase } from "../responseAudio/responseAudioInfo";
import { useResponseAudio } from "../responseAudio/responseAudioStore";

/**
 * TASK-3169 fix: Stop audio appears mid-turn and slides into the red Stop's
 * slot when the turn ends, so a tap aimed at whatever sat there a moment ago
 * landed on it and silenced the reply with a stop frame nobody meant. Like
 * Stop turn (TASK-2681), a press only counts once the button has sat still for
 * STOP_SETTLE_MS since it appeared, moved (`layoutKey` changed), the app woke
 * or the window resized.
 */
export function VoiceStopControl({ playing, onStop, layoutKey, muteBot, shortcut }: {
  playing: boolean; onStop: () => void; layoutKey?: unknown;
  /** TASK-3490: for a spoken-reply bot the same slot is a mute toggle while idle. */
  muteBot?: string;
  /** TASK-3917: the Stop playback key, shown in the hover title. */
  shortcut?: string | null;
}) {
  // TASK-3562: the speaker is mute only and stays put; play/stop sits beside it.
  return (
    <>
      {muteBot && <SpeakerMuteToggle bot={muteBot} />}
      {playing && <SettledVoiceStop onStop={onStop} layoutKey={layoutKey} shortcut={shortcut} />}
    </>
  );
}

/**
 * Idle slot for a bot with Speak on: grey speaker, tap to mute on this device
 * (slashed). Right-click or hold opens the volume, which is the account's.
 */
function SpeakerMuteToggle({ bot }: { bot: string }) {
  const { enabled, volume, setVolume } = useChatVoicePrefs(bot);
  const muted = useSpeakerMuted(bot);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const sliderRef = useRef<HTMLInputElement>(null);
  // Opened from the keyboard, the slider takes focus; a mouse or finger leaves
  // it in the message box, so a phone's keyboard doesn't drop.
  const [opened, setOpened] = useState<"pointer" | "keyboard" | null>(null);
  const onOpenChange = useCallback((open: boolean) => {
    setOpened(open ? (document.activeElement === buttonRef.current ? "keyboard" : "pointer") : null);
  }, []);
  // The popover sits over the draft, so the first edit in this composer closes
  // it. The slider is portaled out of the composer, so its own input isn't one.
  useEffect(() => {
    const composer = opened ? buttonRef.current?.closest("[data-composer-root]") : null;
    if (!composer) return;
    const close = () => setOpened(null);
    composer.addEventListener("input", close);
    composer.addEventListener("paste", close);
    return () => {
      composer.removeEventListener("input", close);
      composer.removeEventListener("paste", close);
    };
  }, [opened]);
  const setMuted = (value: boolean) => useSpeakerMuteStore.getState().setMuted(bot, value);
  const press = useSecondaryPress({ onPress: () => setMuted(!muted), open: opened !== null, onOpenChange });
  if (!enabled) return null;
  const label = muted ? "Unmute spoken replies on this device" : "Mute spoken replies on this device";
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        {...press}
        title={`${label}. Right-click or hold for volume`}
        aria-label={label}
        aria-pressed={muted}
        className={`touch-manipulation select-none h-7 w-7 flex-shrink-0 rounded-lg flex items-center justify-center transition-colors active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 ${muted ? "text-rose-300/80 hover:bg-white/5" : "text-white/45 hover:text-white/75 hover:bg-white/5"}`}
      >
        {muted
          ? <VolumeX aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />
          : <Volume2 aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />}
      </button>
      <AnchoredPopover
        open={opened !== null}
        onClose={() => setOpened(null)}
        anchorRef={buttonRef}
        direction="above"
        align="center"
        offset={8}
        initialFocusRef={opened === "keyboard" ? sliderRef : undefined}
        className="floating-glass-surface select-none w-64 rounded-xl border px-3"
      >
        <div role="dialog" aria-label="Volume">
          <VolumeSlider
            inputRef={sliderRef}
            volume={volume}
            muted={muted}
            onChange={(value) => { if (muted) setMuted(false); setVolume(value); }}
          />
        </div>
      </AnchoredPopover>
    </>
  );
}

function SettledVoiceStop({ onStop, layoutKey, shortcut }: { onStop: () => void; layoutKey?: unknown; shortcut?: string | null }) {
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
  const paused = useResponseAudio((s) => replyPhase(s, engagedReply(s)) === "paused");
  return (
    <button
      type="button"
      onClick={() => {
        if (isSettledStopPress(settledFromRef.current, performance.now())) onStop();
      }}
      onMouseDown={(e) => e.preventDefault()}
      title={shortcut ? `Stop audio (${shortcut} stops all)` : "Stop audio"}
      aria-label="Stop audio"
      className="group touch-manipulation h-7 w-7 flex-shrink-0 rounded-lg border border-cyan-400/40 bg-cyan-500/15 text-cyan-200 flex items-center justify-center transition-colors hover:bg-cyan-500/25 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70"
    >
      {!paused && <Play aria-hidden="true" className="hidden h-4 w-4 fill-current pointer-fine:block pointer-fine:group-hover:hidden pointer-fine:group-focus-visible:hidden" strokeWidth={1.75} />}
      <Square aria-hidden="true" className={`h-3.5 w-3.5 fill-current ${paused ? "" : "pointer-fine:hidden pointer-fine:group-hover:block pointer-fine:group-focus-visible:block"}`} strokeWidth={1.5} />
    </button>
  );
}

export default function VoiceStopButton({ selectedBot }: { selectedBot: string }) {
  const playing = useVoicePlaying(selectedBot);
  return <VoiceStopControl playing={playing} onStop={() => stopVoice(useVoicePlaybackStore.getState(), selectedBot)} />;
}
