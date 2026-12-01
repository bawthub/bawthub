import type { HistoryScope } from "./useContinuitySetting";

/** Right-click: history on retains summaries; history off clears both axes. */
export function toggleHistoryShortcutScope(scope: HistoryScope): HistoryScope {
  if (scope.includes("inline")) return "none";
  return scope === "summaries" ? "inline+summaries" : "inline";
}
