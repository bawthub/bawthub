"use client";

/**
 * Look of the chat input bar's dictation mic (TASK-1003).
 * Listening shows a mic, not a stop square: a square next to the chat's
 * stop-turn button reads as a second "stop turn".
 */

import { Loader2, Mic } from "lucide-react";
import type { DictationStatus } from "./useDictation";

export const DICTATION_LABELS: Record<DictationStatus, string> = {
  idle: "Dictate",
  connecting: "Connecting to speech-to-text…",
  listening: "Stop dictation",
  stopping: "Finishing dictation…",
};

/** Recording look: red fill + pulsing ring, distinct from stop-turn's glow. */
export const DICTATION_LISTENING_CLASS =
  "border-red-400/70 bg-red-500/85 text-white ring-2 ring-red-400/40 animate-pulse";

export function DictationStatusIcon({ status, className = "h-4 w-4" }: {
  status: DictationStatus;
  className?: string;
}): React.ReactElement {
  return status === "connecting" || status === "stopping"
    ? <Loader2 className={`${className} animate-spin`} />
    : <Mic className={className} />;
}
