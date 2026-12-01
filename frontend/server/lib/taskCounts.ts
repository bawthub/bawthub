import { prisma } from "./prisma";

export type TaskCounts = Record<string, Record<string, number>>;

/**
 * Assigned bots only: no synthetic bot ID for unassigned tasks. Like the task
 * list without filters, include archived/finished tasks but exclude DELETED.
 * Absent bot/status pairs are zero; do not load task rows or call llm-bawt.
 */
export async function readTaskCounts(db = prisma): Promise<TaskCounts> {
  const groups = await db.agentTask.groupBy({
    by: ["agentBotId", "status"],
    where: { agentBotId: { not: null }, status: { not: "DELETED" } },
    _count: { _all: true },
  });
  const bots = new Map<string, Record<string, number>>();
  for (const group of groups) {
    if (group.agentBotId === null) continue;
    const statuses = bots.get(group.agentBotId) ?? {};
    statuses[group.status] = group._count._all;
    bots.set(group.agentBotId, statuses);
  }
  return Object.fromEntries(bots);
}
