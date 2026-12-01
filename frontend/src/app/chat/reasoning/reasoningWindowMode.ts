"use client";

import { usePreference } from "@/lib/preferences";

export type ReasoningWindowMode = "docked" | "popout" | "hidden";

export const REASONING_WINDOW_MODE_KEY = "chat-reasoning-window-mode";
export const REASONING_DOCK_EXPANDED_KEY = "chat-reasoning-dock-expanded";
export const DEFAULT_REASONING_WINDOW_MODE: ReasoningWindowMode = "docked";

export const REASONING_WINDOW_MODE_OPTIONS: ReadonlyArray<{
  value: ReasoningWindowMode;
  label: string;
  title: string;
}> = [
  { value: "docked", label: "Dock", title: "Dock reasoning at the top of chat" },
  { value: "popout", label: "Pop", title: "Open a draggable reasoning window" },
  { value: "hidden", label: "Hide", title: "Hide the live reasoning window" },
];

const VALID_MODES = new Set<ReasoningWindowMode>(["docked", "popout", "hidden"]);

function normalizeReasoningWindowMode(value: unknown): ReasoningWindowMode {
  if (value === "expanded" || value === "minimized") return "popout";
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
