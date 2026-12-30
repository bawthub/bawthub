/**
 * TASK-3403: remove what a deleted bot leaves in BawtHub's database.
 *
 * llm-bawt calls this after a bot delete that also purged its data (a
 * throwaway or previewed purge); a profile-only delete keeps the data on
 * purpose and doesn't call it. Every bot-naming column in schema.prisma is
 * classified in BOT_COLUMNS, and deletedBotRows.test.ts fails when a new one
 * isn't, so a new column can't silently leave a remnant.
 *
 * - delete: rows that only mean something while the bot exists.
 * - detach: rows that belong to something else and merely point at the bot;
 *   the pointer is cleared and the row kept.
 * - keep: task history (cards, reviews, edits, activity). Deleting those
 *   would rewrite real cards' history, so a deleted bot's name stays there.
 *
 * TASK-3536: open cards are the exception. A card the bot still owned
 * (anything but COMPLETED/CANCELLED) is unassigned, and one it was working
 * (IN_PROGRESS/WAITING) goes back to QUEUED, so nothing sits on the board owned
 * by a bot nobody can open or message. Closed cards keep the name as history.
 * A profile-only delete keeps the bot's data but runs this step too
 * (`openCardsOnly`), since the bot is gone either way.
 */

import { Prisma, type PrismaClient } from "@prisma/client";
import { INSPECTION_SESSION_TTL_MINUTES } from "./auth/inspectionSessions";
import { announceTaskChange } from "./taskWrites/announce";
import { publishProjectChanged } from "./taskWrites/publish";
import { clearDeletedCoordinator, unassignDeletedBotCard } from "./taskWrites/rows";

export type BotColumnAction = "delete" | "detach" | "keep";

/** `Model.field` for every String column in schema.prisma that names a bot. */
export const BOT_COLUMNS: Readonly<Record<string, BotColumnAction>> = {
  "BotReplyNotification.botId": "delete",
  "AgentTaskSession.botId": "delete",
  "AgentConversationIdentity.botId": "delete",
  "ManagedWorkspace.ownerBotId": "delete",
  "BotInspectionSession.botId": "delete",
  "AvatarSettings.linkedBotSlug": "detach",
  "MonitorEpisode.wakeBotId": "detach",
  "AgentProject.agentBotId": "detach",
  "AgentTask.agentBotId": "detach",
  "AgentTask.coordinatorBotId": "detach",
  "AgentActivity.actorId": "keep",
  "AgentTaskReview.actorId": "keep",
  "AgentTaskReview.requesterBotId": "keep",
  "AgentTaskReviewFinding.resolvedByActorId": "keep",
  "AgentTaskTextRevision.actorId": "keep",
  // Votes judge a model's clips; the bot that was showing it is only context.
  "AvatarClipVote.botSlug": "keep",
  "Feedback.botSlug": "keep",
};

export type DeletedBotCounts = Record<string, number>;

type Tx = Prisma.TransactionClient;
/** `ids`: the cards or projects a step changed, for the boards showing them. */
type StepResult = { count: number; ids?: string[] };

const PROJECT_COLUMN = "AgentProject.agentBotId";
const OPEN_CARD_COLUMN = "AgentTask.agentBotId";
const COORDINATOR_COLUMN = "AgentTask.coordinatorBotId";
const CARD_COLUMNS = [OPEN_CARD_COLUMN, COORDINATOR_COLUMN];

/** Unassign the deleted bot's open cards; the ones it was working go back to QUEUED. */
async function unassignOpenCards(tx: Tx, slug: string, before: Date): Promise<StepResult> {
  const cards = await tx.agentTask.findMany({
    where: { agentBotId: slug, status: { notIn: ["COMPLETED", "CANCELLED"] }, updatedAt: { lt: before } },
    select: { id: true, status: true, projectId: true },
  });
  const ids: string[] = [];
  for (const card of cards) {
    const requeue = card.status === "IN_PROGRESS" || card.status === "WAITING";
    // Guarded on owner and status, so a card reassigned meanwhile is left alone.
    const moved = await unassignDeletedBotCard(tx, { id: card.id, agentBotId: slug, status: card.status }, {
      agentBotId: null,
      ...(requeue ? { status: "QUEUED", waitingOn: null, waitingReason: null, waitingSince: null } : {}),
    });
    if (!moved) continue;
    ids.push(card.id);
    const actor = { actorType: "system", actorId: "bot-delete" };
    await tx.agentActivity.create({ data: {
      ...actor, type: "task.assigned", taskId: card.id, projectId: card.projectId,
      meta: { botId: null, from: slug, reason: "bot_deleted" },
    } });
    if (requeue) {
      await tx.agentActivity.create({ data: {
        ...actor, type: "task.status_changed", taskId: card.id, projectId: card.projectId,
        meta: { from: card.status, to: "QUEUED", reason: "bot_deleted" },
      } });
    }
  }
  return { count: ids.length, ids };
}

/**
 * One step per delete/detach column, in an order the foreign keys allow. Each
 * touches only rows from before `before` (when the delete began), so a bot
 * recreated under the same slug right after keeps its own new rows.
 */
const STEPS: ReadonlyArray<[string, (tx: Tx, slug: string, before: Date) => Promise<StepResult>]> = [
  ["BotReplyNotification.botId", (tx, slug, before) => tx.botReplyNotification.deleteMany({
    where: { botId: slug, createdAt: { lt: before } } })],
  // Sessions (and their turns, by cascade) before the identity they Restrict on.
  ["AgentTaskSession.botId", (tx, slug, before) => tx.agentTaskSession.deleteMany({
    where: { botId: slug, linkedAt: { lt: before } } })],
  ["AgentConversationIdentity.botId", (tx, slug, before) => tx.agentConversationIdentity.deleteMany({
    where: { botId: slug, firstLinkedAt: { lt: before }, taskSessions: { none: {} } } })],
  ["ManagedWorkspace.ownerBotId", (tx, slug, before) => tx.managedWorkspace.deleteMany({
    where: { ownerBotId: slug, createdAt: { lt: before } } })],
  // No creation stamp: a session issued before `before` expires by before + TTL.
  // An install that never enabled inspection may not have this table.
  ["BotInspectionSession.botId", async (tx, slug, before) => {
    const [{ present }] = await tx.$queryRaw<{ present: boolean }[]>`
      SELECT to_regclass('"BotInspectionSession"') IS NOT NULL AS present`;
    if (!present) return { count: 0 };
    const issuedBefore = new Date(before.valueOf() + INSPECTION_SESSION_TTL_MINUTES * 60_000);
    return tx.botInspectionSession.deleteMany({ where: { botId: slug, expiresAt: { lte: issuedBefore } } });
  }],
  ["AvatarSettings.linkedBotSlug", (tx, slug, before) => tx.avatarSettings.updateMany({
    where: { linkedBotSlug: slug, updatedAt: { lt: before } }, data: { linkedBotSlug: null } })],
  // The monitor's wakes fall back to its configured bot; a pending wake
  // addressed to the deleted bot is dropped with it.
  // One statement clears both fields, with the cutoff and recipient checked at
  // write time: Postgres re-evaluates the WHERE on a row a concurrent wake just
  // rewrote, so a new wake (to any bot, even a recreated one under this slug)
  // bumps updatedAt past `before` and is left alone.
  ["MonitorEpisode.wakeBotId", async (tx, slug, before) => {
    const count = await tx.$executeRaw`
      UPDATE "MonitorEpisode" SET
        "wakePending" = CASE WHEN "wakePending"->>'botId' = ${slug} THEN NULL ELSE "wakePending" END,
        "wakeBotId" = CASE WHEN "wakeBotId" = ${slug} THEN NULL ELSE "wakeBotId" END,
        "updatedAt" = now()
      WHERE "updatedAt" < ${before}
        AND ("wakePending"->>'botId' = ${slug} OR "wakeBotId" = ${slug})`;
    return { count };
  }],
  [PROJECT_COLUMN, async (tx, slug, before) => {
    const where = { agentBotId: slug, updatedAt: { lt: before } };
    const ids = (await tx.agentProject.findMany({ where, select: { id: true } })).map(({ id }) => id);
    return { ...await tx.agentProject.updateMany({ where, data: { agentBotId: null } }), ids };
  }],
  // Before the unassign, which bumps updatedAt past the cutoff.
  [COORDINATOR_COLUMN, async (tx, slug, before) => {
    const ids = await clearDeletedCoordinator(tx, slug, before);
    return { count: ids.length, ids };
  }],
  [OPEN_CARD_COLUMN, unassignOpenCards],
];

/**
 * Remove or detach every row naming `slug` from before `before`, in one
 * transaction; counts by column. `openCardsOnly` (a profile-only delete that
 * keeps the bot's data) runs just the open-card steps. Open boards are told
 * which cards and projects changed.
 */
export async function removeDeletedBotRows(
  db: Pick<PrismaClient, "$transaction">,
  slug: string,
  before: Date,
  { openCardsOnly = false }: { openCardsOnly?: boolean } = {},
): Promise<DeletedBotCounts> {
  const changed = { cards: new Set<string>(), projects: new Set<string>() };
  const removed = await db.$transaction(async (tx) => {
    const counts: DeletedBotCounts = {};
    for (const [column, step] of STEPS) {
      if (openCardsOnly && !CARD_COLUMNS.includes(column)) continue;
      const { count, ids } = await step(tx, slug, before);
      if (count) counts[column] = count;
      if (CARD_COLUMNS.includes(column)) for (const id of ids ?? []) changed.cards.add(id);
      if (column === PROJECT_COLUMN) changed.projects = new Set(ids);
    }
    return counts;
  });
  void publishProjectChanged(changed.projects);
  void announceTaskChange(changed.cards);
  return removed;
}

/** For the test: the columns STEPS handles. */
export const HANDLED_COLUMNS: readonly string[] = STEPS.map(([column]) => column);
