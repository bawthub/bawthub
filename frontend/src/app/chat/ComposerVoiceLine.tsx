"use client";

import React, { useEffect, useRef } from "react";
import { composerLineColors } from "./ComposerTurnLine";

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
 * is loud right now. Width is a transform written each animation frame from
 * the voice output's analyser, so React never re-renders for it. Positioned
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
      level = nextVoiceLineLevel(level, loudness);
      line.style.transform = `scaleX(${level.toFixed(3)})`;
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [getAnalyser]);
  return (
    <span
      ref={lineRef}
      aria-hidden="true"
      data-composer-voice-line=""
      className="pointer-events-none absolute -top-px left-3 right-3 h-[2px] origin-center rounded-full"
      style={{
        background: `linear-gradient(to right, transparent, ${tint.color} 30%, ${tint.color} 70%, transparent)`,
        boxShadow: `0 0 10px ${tint.glow}`,
        transform: `scaleX(${VOICE_LINE_MIN})`,
        willChange: "transform",
      }}
    />
  );
}
