import { Prisma } from "@prisma/client";
import type { AgentInitiativeEvent } from "@prisma/client";
import { prisma } from "./prisma";
import { listBots } from "./botInfo";
import { isWorkEligibleBot } from "../../src/lib/botTags";

type InspectorEvent = Pick<AgentInitiativeEvent,
  "id" | "taskId" | "kind" | "outcome" | "generation" | "turnId" | "createdAt">;

/** Public read model, separate from the internal lease/checkpoint API. A saved
 * session reference alone grants nothing: its durable identity must belong to
 * this user and a currently eligible bot. Unknown provenance stays hidden. */
export async function listInitiatives(userId: string) {
  if (!userId.trim()) throw new Error("Initiative user is required");
  const bots = (await listBots({ fresh: true, throwOnError: true }))
    .filter(isWorkEligibleBot).map((bot) => bot.slug);
  if (!bots.length) return [];
  return prisma.$transaction((tx) => readInitiatives(tx, userId, bots),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

async function readInitiatives(tx: Prisma.TransactionClient, userId: string, bots: string[]) {
  const ids = await tx.$queryRaw<Array<{ taskId: string }>>(Prisma.sql`
    SELECT s."taskId" FROM "AgentInitiativeState" s
    JOIN "AgentConversationIdentity" i ON i."sessionId" = s."runSessionId"
    WHERE i."userId" = ${userId} AND i."botId" IN (${Prisma.join(bots)})
      AND (s."leaseOwner" IS NULL OR s."leaseOwner" = i."botId")
    ORDER BY s."updatedAt" DESC, s."taskId" ASC LIMIT 201
  `);
  if (ids.length > 200) throw new Error("More than 200 visible initiatives");
  if (!ids.length) return [];
  const states = await tx.agentInitiativeState.findMany({
    where: { taskId: { in: ids.map((row) => row.taskId) } },
    orderBy: [{ updatedAt: "desc" }, { taskId: "asc" }],
    select: {
      taskId: true, objective: true, acceptanceCriteria: true, currentTaskRef: true,
      nextAction: true, completedEvidence: true, blockers: true, operationIds: true,
      pendingCallbacks: true, mandateVersion: true, generation: true,
      unresolvedUncertainty: true, leaseOwner: true, leaseExpiresAt: true,
      runTurnId: true, updatedAt: true,
      task: { select: { id: true, shortId: true, title: true, status: true } },
    },
  });
  // Partition before bounding: a busy initiative cannot consume another's
  // history allowance. The 21st row is only a truthful truncation indicator.
  const events = await tx.$queryRaw<InspectorEvent[]>(Prisma.sql`
    SELECT "id", "taskId", "kind", "outcome", "generation", "turnId", "createdAt"
    FROM (
      SELECT e.*, ROW_NUMBER() OVER (
        PARTITION BY e."taskId" ORDER BY e."createdAt" DESC, e."id" DESC
      ) AS ordinal
      FROM "AgentInitiativeEvent" e
      JOIN "AgentConversationIdentity" i ON i."sessionId" = e."sessionId"
      WHERE e."taskId" IN (${Prisma.join(ids.map((row) => row.taskId))})
        AND i."userId" = ${userId} AND i."botId" IN (${Prisma.join(bots)})
    ) visible_events
    WHERE ordinal <= 21
    ORDER BY "taskId" ASC, "createdAt" DESC, "id" DESC
  `);
  return states.map((state) => {
    const history = events.filter((event) => event.taskId === state.taskId);
    return { ...state, events: history.slice(0, 20), historyTruncated: history.length > 20 };
  });
}
