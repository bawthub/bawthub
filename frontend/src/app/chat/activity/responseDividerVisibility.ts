"use client";

import { usePreference } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

/**
 * TASK-2124: per-user Show/Hide for the per-call response dividers
 * (TASK-2110). Hidden renders no divider and no slot anywhere; tool cards keep
 * their order and grouping. Persisted like the reasoning window mode.
 */
export type ResponseDividerMode = "show" | "hide";

export const RESPONSE_DIVIDERS_KEY = ACCOUNT_PREF_KEYS.chatResponseDividers;
export const DEFAULT_RESPONSE_DIVIDER_MODE: ResponseDividerMode = "show";

export const RESPONSE_DIVIDER_OPTIONS: ReadonlyArray<{
  value: ResponseDividerMode;
  label: string;
  title: string;
}> = [
  { value: "show", label: "Show", title: "Show a divider before each LLM call's tools" },
  { value: "hide", label: "Hide", title: "Hide the per-call dividers between tool cards" },
];

export function normalizeResponseDividerMode(value: unknown): ResponseDividerMode {
  return value === "hide" ? "hide" : DEFAULT_RESPONSE_DIVIDER_MODE;
}

export function useResponseDividerMode(): [ResponseDividerMode, (value: ResponseDividerMode) => void] {
  const [raw, setRaw] = usePreference<ResponseDividerMode>(RESPONSE_DIVIDERS_KEY, DEFAULT_RESPONSE_DIVIDER_MODE);
  return [normalizeResponseDividerMode(raw), setRaw];
}

export function useResponseDividersVisible(): boolean {
  return useResponseDividerMode()[0] === "show";
}
