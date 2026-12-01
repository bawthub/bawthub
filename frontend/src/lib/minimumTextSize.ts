"use client";

import { usePreference } from "./preferences";

export const MINIMUM_TEXT_SIZE_KEY = "minimum-text-size";
export const DEFAULT_MINIMUM_TEXT_SIZE = 12;
export const MINIMUM_TEXT_SIZE_OPTIONS = [11, 12, 13, 14, 15, 16] as const;
export type MinimumTextSize = typeof MINIMUM_TEXT_SIZE_OPTIONS[number];

export function normalizeMinimumTextSize(value: unknown): MinimumTextSize {
  return typeof value === "number" && MINIMUM_TEXT_SIZE_OPTIONS.includes(value as MinimumTextSize)
    ? value as MinimumTextSize
    : DEFAULT_MINIMUM_TEXT_SIZE;
}

export function useMinimumTextSize(): [MinimumTextSize, (value: MinimumTextSize) => void] {
  const [raw, set] = usePreference<unknown>(MINIMUM_TEXT_SIZE_KEY, DEFAULT_MINIMUM_TEXT_SIZE);
  return [normalizeMinimumTextSize(raw), set];
}
