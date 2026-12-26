import type { WorkspaceLens } from "@/lib/repoWorkspace";

/** Repos › Changes' views, shown as header-row view tabs (TASK-2168). */
export const LENSES: Array<{ id: WorkspaceLens; label: string }> = [
  { id: "all", label: "All repos" },
  { id: "repo", label: "Repository" },
  { id: "bot", label: "Bots" },
  { id: "turn", label: "Turns" },
  { id: "task", label: "Tasks" },
  { id: "status", label: "Status" },
];
