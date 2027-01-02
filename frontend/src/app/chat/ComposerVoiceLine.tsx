"use client";

import React, { useEffect, useRef } from "react";
import { cancelCappedFrame, requestCappedFrame } from "@/lib/cappedFrame";
import { composerLineColors } from "./ComposerTurnLine";

/** A mirrored call reports speech too, but only the window playing it has audio. */
export function callVoiceAnalyser(botId: string, speaking: boolean, call: {
  isInCall: boolean; callBot: string | null; outputAnalyserRef: React.RefObject<AnalyserNode | null>;
} | null) {
  return speaking && call?.isInCall && call.callBot === botId ? call.outputAnalyserRef.current : null;
}

/** Silence between words shrinks the line to this stub instead of hiding it. */
export const VOICE_LINE_MIN = 0.12;
/** The width reduced motion holds while the reply plays. */
const VOICE_LINE_STILL = 0.6;

/** Loudness (0..1) of one analyser frame: RMS of the byte waveform, with the
 * same gain the assist orb uses so normal speech fills most of the range. */
export function voiceLoudness(frame: Uint8Array): number {
  if (!frame.length) return 0;
  let sum = 0;
  for (const v of frame) sum += ((v - 128) / 128) ** 2;
  return Math.min(1, Math.sqrt(sum / frame.length) * 4);
}

/** Next line width (VOICE_LINE_MIN..1) from the last one and the current
 * loudness: quick to grow, slower to shrink, so it breathes rather than
 * flickers. */
export function nextVoiceLineLevel(prev: number, loudness: number): number {
  const target = Math.max(VOICE_LINE_MIN, Math.min(1, loudness));
  return prev + (target - prev) * (target > prev ? 0.55 : 0.12);
}

/** TASK-3489: the composer's lit top edge while this pane's reply is being
 * spoken. The bot's own colour, like the working line, but centred and as
 * wide as the voice
 * is loud right now. Width is a transform written on the shared 30 fps
 * scheduler from the voice output's analyser, so React never re-renders for it. Positioned
 * against the composer panel, like ComposerTurnLine. */
export default function ComposerVoiceLine({ getAnalyser, color }: { getAnalyser: () => AnalyserNode | null; color: string }): React.ReactElement {
  const tint = composerLineColors(color);
  const lineRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const line = lineRef.current;
    if (!line) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      line.style.transform = `scaleX(${VOICE_LINE_STILL})`;
      return;
    }
    let level = VOICE_LINE_MIN;
    let frame: Uint8Array<ArrayBuffer> | null = null;
    let raf = 0;
    const draw = () => {
      const analyser = getAnalyser();
      let loudness = 0;
      if (analyser) {
        if (frame?.length !== analyser.fftSize) frame = new Uint8Array(analyser.fftSize);
        analyser.getByteTimeDomainData(frame);
        loudness = voiceLoudness(frame);
      }
      // Twice: the smoothing is tuned for 60 steps a second.
      level = nextVoiceLineLevel(nextVoiceLineLevel(level, loudness), loudness);
      line.style.transform = `scaleX(${level.toFixed(3)})`;
      raf = requestCappedFrame(draw);
    };
    raf = requestCappedFrame(draw);
    return () => cancelCappedFrame(raf);
  }, [getAnalyser]);
  return (
    <span
      ref={lineRef}
      aria-hidden="true"
      data-composer-voice-line=""
      className="pointer-events-none absolute -top-px left-3 right-3 h-[2px] origin-center rounded-full"
      style={{
        /* TASK-3667: the same soft fade, more vibrant: the full bot colour, a
         * gently brightened middle and a wider, stronger two-layer glow. The
         * glow is a drop-shadow, which follows the gradient's alpha, so the
         * line and its glow both fade to nothing at the ends (a box-shadow
         * left a hard-edged box there). */
        background: `linear-gradient(to right, transparent, ${color} 25%, color-mix(in oklch, ${color} 75%, white) 50%, ${color} 75%, transparent)`,
        filter: `drop-shadow(0 0 4px ${color}) drop-shadow(0 0 10px ${tint.glow})`,
        transform: `scaleX(${VOICE_LINE_MIN})`,
        willChange: "transform",
      }}
    />
  );
}
