"use client";

import { usePreference } from "@/lib/preferences";

/** "inline" (TASK-3102) shows live reasoning inside the reply; it replaced the
 *  docked top drawer, and a saved "docked" reads as "inline". */
export type ReasoningWindowMode = "inline" | "popout" | "hidden";

export const REASONING_WINDOW_MODE_KEY = "chat-reasoning-window-mode";
export const DEFAULT_REASONING_WINDOW_MODE: ReasoningWindowMode = "inline";

export const REASONING_WINDOW_MODE_OPTIONS: ReadonlyArray<{
  value: ReasoningWindowMode;
  label: string;
  title: string;
}> = [
  { value: "inline", label: "In reply", title: "Show live reasoning inside the reply" },
  { value: "popout", label: "Pop", title: "Open a draggable reasoning window" },
  { value: "hidden", label: "Hide", title: "Hide live reasoning text" },
];

const VALID_MODES = new Set<ReasoningWindowMode>(["inline", "popout", "hidden"]);

export function normalizeReasoningWindowMode(value: unknown): ReasoningWindowMode {
  if (value === "expanded" || value === "minimized") return "popout";
  if (value === "docked") return "inline";
  return typeof value === "string" && VALID_MODES.has(value as ReasoningWindowMode)
    ? (value as ReasoningWindowMode)
    : DEFAULT_REASONING_WINDOW_MODE;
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
