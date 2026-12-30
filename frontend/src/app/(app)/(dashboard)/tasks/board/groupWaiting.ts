import type { AllTasksRow } from "../_components/useTasksGrid";

// WAITING never sits on the operator (NEEDS_USER is the status that needs them), so
// grouping follows waitingOn alone.
export const WAIT_GROUPS = [
  { id: "decision", label: "Decision" },
  { id: "restart", label: "Restart" },
  { id: "release", label: "Release / integration" },
  { id: "external", label: "External" },
] as const;

export type WaitGroup = (typeof WAIT_GROUPS)[number];
type WaitGroupId = WaitGroup["id"];
type Waiting = Pick<AllTasksRow, "waitingOn">;

export function groupWaiting<T extends Waiting>(tasks: readonly T[]): Record<WaitGroupId, T[]> {
  const groups: Record<WaitGroupId, T[]> = { decision: [], restart: [], release: [], external: [] };
  for (const task of tasks) {
    const group = task.waitingOn === "DECISION" ? "decision"
      : task.waitingOn === "RESTART" ? "restart"
      : task.waitingOn === "RELEASE" ? "release" : "external";
    groups[group].push(task);
  }
  return groups;
}
