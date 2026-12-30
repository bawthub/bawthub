// TASK-4685: what the task popup says and offers about a card's coordinator. Pure.

import type { TaskStatus } from "@/lib/taskStatuses";

interface Candidate {
  slug: string;
  capabilities?: string[] | null;
}

/**
 * The bots a card's coordinator can be: every one holding `coordinate`, less
 * the card's own worker. The current one stays listed if it lost the capability.
 */
export function coordinatorChoices(
  bots: readonly Candidate[],
  { agentBotId, coordinatorBotId }: { agentBotId?: string | null; coordinatorBotId?: string | null },
): string[] {
  const able = bots.filter((bot) => bot.capabilities?.includes("coordinate")).map((bot) => bot.slug);
  if (coordinatorBotId && !able.includes(coordinatorBotId)) able.push(coordinatorBotId);
  return able.filter((slug) => slug !== agentBotId);
}

/** Whether a board card names its coordinator: always in REVIEW, and on started work that has one. */
export function showsCoordinator({ status, coordinatorBotId }: { status: TaskStatus; coordinatorBotId?: string | null }): boolean {
  return status === "REVIEW" || (Boolean(coordinatorBotId) && (status === "NEEDS_USER" || status === "IN_PROGRESS"));
}

/** What happens next, in a sentence; `name` is the coordinator's, null when none is set. */
export function coordinatorStatus(status: TaskStatus, name: string | null): string {
  if (status === "REVIEW") {
    return name
      ? `${name} has the review. Choosing another coordinator sends it to them instead.`
      : "Finding a coordinator to check this.";
  }
  if (status === "NEEDS_USER") return "This decision needs you. Changing the coordinator won’t move it out of Look at.";
  return name
    ? `${name} will be notified when the work is ready.`
    : "An available coordinator will check the work when it’s ready.";
}
