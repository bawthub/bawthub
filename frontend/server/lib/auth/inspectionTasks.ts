import type { Prisma, PrismaClient } from "@prisma/client";

const TASK_LIMIT = 20;

/** Internal read projection, not a task ACL or a generic task-list proxy. */
export async function loadInspectionTasks(
  db: Pick<PrismaClient, "agentTask">,
  /** Caller must supply the principal from a currently valid installation grant. */
  principal: { userId: string; botId: string },
) {
  const { userId, botId } = principal;
  if (!userId || !botId) return [];

  // The task table is tenant-wide. Assignment alone doesn't establish a user
  // boundary: also require a conversation link to this exact user/bot pair.
  const query = {
    where: {
      agentBotId: botId,
      archivedAt: null,
      status: { not: "DELETED" },
      taskSessions: { some: { userId, botId, identity: { userId, botId } } },
    },
    select: { shortId: true, title: true, status: true, priority: true },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    take: TASK_LIMIT,
  } satisfies Prisma.AgentTaskFindManyArgs;
  return db.agentTask.findMany(query);
}
