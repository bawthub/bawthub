import { useCallback } from "react";
import { usePreference } from "@/lib/preferences";
import {
  DEFAULT_TOOL_CARD_AUTO_DENSITY,
  DEFAULT_TOOL_CARD_DENSITY_SETTING,
  TOOL_CARD_AUTO_DENSITY_KEY,
  TOOL_CARD_DENSITY_KEY,
  resolveToolCardDensity,
  toToolCardDensitySetting,
  type ToolCardAutoDensity,
  type ToolCardDensity,
  type ToolCardDensitySetting,
} from "./toolCardDensity";

/** The saved Auto/Min/Med/Full choice (from the once-loaded preferences snapshot). */
export function useToolCardDensitySetting(): [ToolCardDensitySetting, (value: ToolCardDensitySetting) => void] {
  const [raw, set] = usePreference<ToolCardDensitySetting>(TOOL_CARD_DENSITY_KEY, DEFAULT_TOOL_CARD_DENSITY_SETTING);
  return [toToolCardDensitySetting(raw), set];
}

/** Auto mode's per-family states. */
export function useToolCardAutoDensity(): [ToolCardAutoDensity, (value: ToolCardAutoDensity) => void] {
  return usePreference<ToolCardAutoDensity>(TOOL_CARD_AUTO_DENSITY_KEY, DEFAULT_TOOL_CARD_AUTO_DENSITY);
}

/**
 * TASK-2834: one resolver per transcript level — `densityFor(toolName)` gives
 * the density a card renders at. Both values come from the preferences store,
 * so this does no fetching; it only changes identity when a setting changes.
 */
export function useToolCardDensityResolver(): { setting: ToolCardDensitySetting; densityFor: (toolName: string) => ToolCardDensity } {
  const [setting] = useToolCardDensitySetting();
  const [auto] = useToolCardAutoDensity();
  const densityFor = useCallback((toolName: string) => resolveToolCardDensity(setting, auto, toolName), [setting, auto]);
  return { setting, densityFor };
}
