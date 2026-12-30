"use client";

/**
 * TASK-2616: hear a listed voice before picking it. Each picker owns one
 * `useVoicePreview`; the button plays the server's fixed sample line through
 * that voice's own provider (cached after the first play), tapping again
 * stops it, and starting any preview stops whichever one was playing.
 */

import { useCallback } from "react";
import { Loader2, Play, Square } from "lucide-react";
import { auditionKey } from "./audition";
import { useVoiceAudition } from "./useVoiceAudition";

export type VoicePreviewState = "idle" | "loading" | "playing";

/** A missing backend URL (still resolving) reports `available: false`; `call` voices don't need one. */
export function useVoicePreview(backendServerUrl: string | null, kind: "listed" | "call" = "listed") {
  const audition = useVoiceAudition(backendServerUrl ?? "");
  const { playingKey, loadingKey, error, toggle: toggleAudition, stop } = audition;
  const keyOf = (voiceId: string) => auditionKey({ kind, voice: voiceId });
  const stateOf = (voiceId: string): VoicePreviewState => {
    const key = keyOf(voiceId);
    return playingKey === key ? "playing" : loadingKey === key ? "loading" : "idle";
  };
  const errorOf = (voiceId: string) => (error?.key === keyOf(voiceId) ? error.message : null);
  const toggle = useCallback(
    (voiceId: string) => void toggleAudition({ kind, voice: voiceId }, ""),
    [toggleAudition, kind],
  );
  return { stateOf, errorOf, toggle, stop, available: kind === "call" || !!backendServerUrl };
}

export type VoicePreview = ReturnType<typeof useVoicePreview>;

export function VoicePreviewButton({ preview, voiceId, label, className = "", tabIndex }: {
  preview: VoicePreview;
  voiceId: string;
  /** The voice's display name, for the accessible label. */
  label: string;
  className?: string;
  /** -1 where the surrounding widget offers its own keyboard route (a Select option). */
  tabIndex?: number;
}) {
  const state = preview.stateOf(voiceId);
  const error = preview.errorOf(voiceId);
  const action = state === "idle" ? `Preview ${label}` : `Stop preview of ${label}`;
  return (
    <button type="button" aria-label={action} title={error ?? action} aria-pressed={state !== "idle"}
      disabled={!preview.available} tabIndex={tabIndex}
      onClick={(event) => { event.stopPropagation(); preview.toggle(voiceId); }}
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") event.stopPropagation(); }}
      className={`flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40 ${
        error ? "text-rose-300" : state === "idle" ? "text-white/60 hover:text-cyan-200" : "text-cyan-200"} ${className}`}>
      {state === "loading"
        ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" />
        : state === "playing"
          ? <Square aria-hidden="true" className="h-3.5 w-3.5 fill-current" />
          : <Play aria-hidden="true" className="h-4 w-4" />}
    </button>
  );
}
