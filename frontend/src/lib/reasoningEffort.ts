import type { ModelEndpoint } from "@/lib/api-types";
import type { SelectOption } from "@/lib/ui";

const LABELS: Record<string, string> = {
  none: "Off", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max",
};
/** Claude Code's own levels, for a model whose list isn't known. */
const AGENT_LEVELS = ["low", "medium", "high", "xhigh", "max"];

/** The thinking levels a bot can pick on its model, lightest first; empty means no choice. */
export function effortLevels(endpoint: ModelEndpoint | null | undefined, chat: boolean): string[] {
  return endpoint?.reasoning_efforts ?? (chat ? [] : AGENT_LEVELS);
}

export function effortOptions(levels: string[], defaultLabel = "Default"): SelectOption[] {
  return [{ value: "", label: defaultLabel }, ...levels.map((value) => ({ value, label: LABELS[value] ?? value }))];
}

/** The saved level, or "" (Default) when this model doesn't have it: the server won't send it either. */
export function shownEffort(saved: unknown, levels: string[]): string {
  const level = typeof saved === "string" ? saved.trim().toLowerCase() : "";
  return levels.includes(level) ? level : "";
}
