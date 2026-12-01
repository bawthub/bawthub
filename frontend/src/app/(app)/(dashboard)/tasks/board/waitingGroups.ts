import type { AllTasksRow } from "../_components/useTasksGrid";

export const WAIT_GROUPS = [
  { id: "decision", label: "Needs you" },
  { id: "restart", label: "Restart" },
  { id: "release", label: "Release / integration" },
  { id: "external", label: "External" },
] as const;

export type WaitGroup = (typeof WAIT_GROUPS)[number];
type WaitGroupId = WaitGroup["id"];
type Waiting = Pick<AllTasksRow, "waitingOn" | "waitingReason">;

export function groupWaiting<T extends Waiting>(tasks: readonly T[], operator: string): Record<WaitGroupId, T[]> {
  const groups: Record<WaitGroupId, T[]> = { decision: [], restart: [], release: [], external: [] };
  // Match the signed-in user by whole name/handle, not a substring (e.g. Sam
  // isn't named in “sample”). Nobody's identity is baked into the board.
  const name = operator.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const namesOperator = name ? new RegExp(`(?:^|[^\\p{L}\\p{N}_])${name}(?=$|[^\\p{L}\\p{N}_])`, "iu") : null;
  for (const task of tasks) {
    const group = task.waitingOn === "DECISION" || namesOperator?.test(task.waitingReason ?? "") ? "decision"
      : task.waitingOn === "RESTART" ? "restart"
      : task.waitingOn === "RELEASE" ? "release" : "external";
    groups[group].push(task);
  }
  return groups;
}
