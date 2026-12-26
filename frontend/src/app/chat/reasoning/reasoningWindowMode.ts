"use client";

import { useCallback } from "react";
import { usePreference } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

/**
 * How live reasoning shows (TASK-3118 r2):
 *  - "auto": the thought being written types out inside the reply, then goes.
 *  - "min": the thought being written is a folded two-line card, then goes.
 *  - "show": thoughts stay in the reply as folded rows between the steps.
 *  - "popout": a draggable window on desktop; the top drawer on touch.
 *  - "hidden": no thoughts at all, live or finished, whatever keep-open says.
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
  { value: "hidden", label: "Hide", title: "Never show reasoning" },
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

const MODE_BEFORE_HIDE_KEY = ACCOUNT_PREF_KEYS.reasoningModeBeforeHide;

export function useReasoningKeepOpen(): [boolean, (value: boolean) => void] {
  return usePreference<boolean>(REASONING_KEEP_OPEN_KEY, false);
}

/** TASK-4077: on for installs set up from this version on. When a reply ends,
 *  its last thought folds at once instead of staying open to be read. */
export const REASONING_FOLD_AT_END_KEY = ACCOUNT_PREF_KEYS.reasoningFoldAtEnd;

export function useReasoningFoldAtEnd(): boolean {
  return usePreference<boolean>(REASONING_FOLD_AT_END_KEY, false)[0];
}

export function useReasoningWindowMode(): [
  ReasoningWindowMode,
  (value: ReasoningWindowMode) => void,
] {
  const [rawMode, setRawMode] = usePreference<ReasoningWindowMode>(
    REASONING_WINDOW_MODE_KEY,
    DEFAULT_REASONING_WINDOW_MODE,
  );
  const [, setBeforeHide] = usePreference<ReasoningWindowMode>(MODE_BEFORE_HIDE_KEY, DEFAULT_REASONING_WINDOW_MODE);
  const mode = normalizeReasoningWindowMode(rawMode);
  const setMode = useCallback((next: ReasoningWindowMode) => {
    if (next === "hidden" && mode !== "hidden") setBeforeHide(mode);
    setRawMode(next);
  }, [mode, setBeforeHide, setRawMode]);
  return [mode, setMode];
}

/** What the quick menu's Thinking tile shows (TASK-4149). */
export type QuickThinking = "auto" | "open" | "hidden";

/** The tile's state and its next step: auto, open, hidden, then back to the
 *  mode in use before hiding, whichever control hid it. */
export function useQuickThinking(): [QuickThinking, () => void] {
  const [mode, setMode] = useReasoningWindowMode();
  const [keepOpen, setKeepOpen] = useReasoningKeepOpen();
  const [savedMode] = usePreference<ReasoningWindowMode>(MODE_BEFORE_HIDE_KEY, DEFAULT_REASONING_WINDOW_MODE);
  const state: QuickThinking = mode === "hidden" ? "hidden" : keepOpen ? "open" : "auto";
  const next = () => {
    if (state === "auto") return setKeepOpen(true);
    setKeepOpen(false);
    if (state === "open") return setMode("hidden");
    const before = normalizeReasoningWindowMode(savedMode);
    setMode(before === "hidden" ? DEFAULT_REASONING_WINDOW_MODE : before);
  };
  return [state, next];
}
