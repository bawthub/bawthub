"use client";

import { usePreference } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

/**
 * How live reasoning shows (TASK-3118 r2):
 *  - "auto": the thought being written types out inside the reply, then goes.
 *  - "min": the thought being written is a folded two-line card, then goes.
 *  - "show": thoughts stay in the reply as folded rows between the steps.
 *  - "popout": a draggable window on desktop; the top drawer on touch.
 *  - "hidden": nothing while thinking.
 * Finished thoughts tuck away, except in "show" or with the quick menu's
 * keep-open lightbulb on (TASK-3150).
 * Saved "inline"/"docked" (older names) read as "auto".
 */
export type ReasoningWindowMode = "auto" | "min" | "show" | "popout" | "hidden";

export const REASONING_WINDOW_MODE_KEY = ACCOUNT_PREF_KEYS.reasoningWindowMode;
export const DEFAULT_REASONING_WINDOW_MODE: ReasoningWindowMode = "auto";

export const REASONING_WINDOW_MODE_OPTIONS: ReadonlyArray<{
  value: ReasoningWindowMode;
  label: string;
  title: string;
}> = [
  { value: "auto", label: "Auto", title: "Type the current thought out in the reply, then tuck it away" },
  { value: "min", label: "Min", title: "Show the current thought as a small card, then tuck it away" },
  { value: "show", label: "Show", title: "Keep every thought in the reply" },
  { value: "popout", label: "Pop", title: "Show reasoning in its own window" },
  { value: "hidden", label: "Hide", title: "Hide reasoning while the bot thinks" },
];

const VALID_MODES = new Set<ReasoningWindowMode>(["auto", "min", "show", "popout", "hidden"]);

export function normalizeReasoningWindowMode(value: unknown): ReasoningWindowMode {
  if (value === "expanded" || value === "minimized") return "popout";
  if (value === "docked" || value === "inline") return "auto";
  return typeof value === "string" && VALID_MODES.has(value as ReasoningWindowMode)
    ? (value as ReasoningWindowMode)
    : DEFAULT_REASONING_WINDOW_MODE;
}

/** Finished thoughts start visible only in "show". */
export function thoughtsShownByDefault(mode: ReasoningWindowMode): boolean {
  return mode === "show";
}

/** TASK-3150: one quick-menu lightbulb. On, thoughts never tuck away, on
 *  every turn (live and reloaded); off, the mode's auto-hide applies. */
export const REASONING_KEEP_OPEN_KEY = ACCOUNT_PREF_KEYS.reasoningKeepOpen;

export function useReasoningKeepOpen(): [boolean, (value: boolean) => void] {
  return usePreference<boolean>(REASONING_KEEP_OPEN_KEY, false);
}

export function useReasoningWindowMode(): [
  ReasoningWindowMode,
  (value: ReasoningWindowMode) => void,
] {
  const [rawMode, setRawMode] = usePreference<ReasoningWindowMode>(
    REASONING_WINDOW_MODE_KEY,
    DEFAULT_REASONING_WINDOW_MODE,
  );
  return [normalizeReasoningWindowMode(rawMode), setRawMode];
}
