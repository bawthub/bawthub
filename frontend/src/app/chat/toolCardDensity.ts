import type { ToolChipFamily } from "@/lib/toolChipColors";
import { getToolMeta } from "./toolRegistry";
import { normalizeToolName } from "./toolPresentation";
import { accountPreferenceDefault } from "@/lib/productDefaults";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

/**
 * Global tool-card density preference.
 *
 * Controls how tool-call cards render across the transcript — set once from the
 * composer popup (StatusActionsPopover) and read by every tool-card renderer
 * (AssistantTurn's interleaved cards + the legacy AgentActivityRow group).
 *
 * Replaces the old boolean `chat-auto-expand-tools` toggle: the interleaved
 * turn renderer dropped the per-group segmented control, so a single global
 * setting is the one place to choose minimized / medium / full.
 *
 *   "minimal"  → header only; a long call opens fully while written and run, others show a short (~96px) preview after 1 second running
 *   "preview"  → clipped (~160px) body; a long call opens fully while written and run [default, "medium"]
 *   "expanded" → header + full body
 *
 * Maps directly onto ClaudeToolCallCard / AgentActivityRow's `groupViewLevel`.
 */
export type ToolCardDensity = "minimal" | "preview" | "expanded";

/** Preferences key (persisted via usePreference). */
export const TOOL_CARD_DENSITY_KEY = ACCOUNT_PREF_KEYS.toolCardDensity;

/** Medium is the sensible default — informative without flooding the page. */
export const DEFAULT_TOOL_CARD_DENSITY: ToolCardDensity = "preview";

/** The saved choice: a fixed density for every card, or "auto" (per tool family). */
export type ToolCardDensitySetting = ToolCardDensity | "auto";

/**
 * TASK-2834: Auto mode's per-family states (Settings → Appearance). A family
 * without its own state uses `default`; unset everything is Medium, so picking
 * Auto changes nothing until families are set.
 */
export type ToolCardAutoDensity = {
  default?: ToolCardDensity;
  families?: Partial<Record<ToolChipFamily, ToolCardDensity>>;
  /** TASK-3415: one tool's own state, keyed by its short name; beats its family. */
  tools?: Record<string, ToolCardDensity>;
};
export const TOOL_CARD_AUTO_DENSITY_KEY = ACCOUNT_PREF_KEYS.toolCardAutoDensity;
export const EMPTY_TOOL_CARD_AUTO_DENSITY: ToolCardAutoDensity = {};

/**
 * TASK-2896: what a user with nothing saved gets — Auto, with file edits in
 * full, messaging and memory as previews and everything else minimized.
 */
export const DEFAULT_TOOL_CARD_DENSITY_SETTING: ToolCardDensitySetting =
  accountPreferenceDefault<ToolCardDensitySetting>(TOOL_CARD_DENSITY_KEY, "auto");
export const DEFAULT_TOOL_CARD_AUTO_DENSITY: ToolCardAutoDensity =
  accountPreferenceDefault<ToolCardAutoDensity>(TOOL_CARD_AUTO_DENSITY_KEY, EMPTY_TOOL_CARD_AUTO_DENSITY);

const DENSITIES: ReadonlySet<string> = new Set(["minimal", "preview", "expanded"]);
const asDensity = (value: unknown): ToolCardDensity | undefined =>
  typeof value === "string" && DENSITIES.has(value) ? value as ToolCardDensity : undefined;

/** A stored value that is not a known setting falls back to the default. */
export function toToolCardDensitySetting(value: unknown): ToolCardDensitySetting {
  return value === "auto" ? "auto" : asDensity(value) ?? DEFAULT_TOOL_CARD_DENSITY;
}

/** Auto's state for a family (its own, else the Default, else Medium). */
export function autoDensityForFamily(auto: ToolCardAutoDensity | null | undefined, family: ToolChipFamily): ToolCardDensity {
  return asDensity(auto?.families?.[family]) ?? asDensity(auto?.default) ?? DEFAULT_TOOL_CARD_DENSITY;
}

/**
 * TASK-3415: the key a per-tool state is saved under. Trimmed and reduced to the
 * short name, so `mcp__bawthub__tasks_board` and `tasks_board` are one tool.
 */
export function toolDensityKey(name: string): string {
  const trimmed = name.trim();
  return trimmed ? normalizeToolName(trimmed) : "";
}

/** The density one card renders at under the saved setting. */
export function resolveToolCardDensity(
  setting: ToolCardDensitySetting,
  auto: ToolCardAutoDensity | null | undefined,
  toolName: string,
): ToolCardDensity {
  if (setting !== "auto") return asDensity(setting) ?? DEFAULT_TOOL_CARD_DENSITY;
  const own = asDensity(auto?.tools?.[toolDensityKey(toolName)]);
  return own ?? autoDensityForFamily(auto, getToolMeta(toolName).family);
}

/** Segmented-control options, in display order. */
export const TOOL_CARD_DENSITY_OPTIONS: ReadonlyArray<{
  value: ToolCardDensitySetting;
  label: string;
  title: string;
}> = [
  { value: "auto", label: "Auto", title: "Auto — each tool type uses its state from Settings → Appearance" },
  { value: "minimal", label: "Min", title: "Minimized — long calls open while written, header only when done" },
  { value: "preview", label: "Med", title: "Medium — full while running, preview when done" },
  { value: "expanded", label: "Full", title: "Full — entire output" },
];
