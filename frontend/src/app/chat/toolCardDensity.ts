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
 *   "minimal"  → header only; pending tools show a short (~96px) preview after 1 second
 *   "preview"  → clipped (~160px) body when done; full body while running [default, "medium"]
 *   "expanded" → header + full body
 *
 * Maps directly onto ClaudeToolCallCard / AgentActivityRow's `groupViewLevel`.
 */
export type ToolCardDensity = "minimal" | "preview" | "expanded";

/** Preferences key (persisted via usePreference). */
export const TOOL_CARD_DENSITY_KEY = "chat-tool-card-density";

/** Medium is the sensible default — informative without flooding the page. */
export const DEFAULT_TOOL_CARD_DENSITY: ToolCardDensity = "preview";

/** Segmented-control options, in display order. */
export const TOOL_CARD_DENSITY_OPTIONS: ReadonlyArray<{
  value: ToolCardDensity;
  label: string;
  title: string;
}> = [
  { value: "minimal", label: "Min", title: "Minimized — preview after 1 second running, header only when done" },
  { value: "preview", label: "Med", title: "Medium — full while running, preview when done" },
  { value: "expanded", label: "Full", title: "Full — entire output" },
];
