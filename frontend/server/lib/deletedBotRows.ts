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
 */

import { Prisma, type PrismaClient } from "@prisma/client";
import { INSPECTION_SESSION_TTL_MINUTES } from "./auth/inspectionSessions";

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
  "AgentTask.agentBotId": "keep",
  "AgentActivity.actorId": "keep",
  "AgentTaskReview.actorId": "keep",
  "AgentTaskReview.requesterBotId": "keep",
  "AgentTaskReviewFinding.resolvedByActorId": "keep",
  "AgentTaskTextRevision.actorId": "keep",
};

export type DeletedBotCounts = Record<string, number>;

type Tx = Prisma.TransactionClient;

/**
 * One step per delete/detach column, in an order the foreign keys allow. Each
 * touches only rows from before `before` (when the delete began), so a bot
 * recreated under the same slug right after keeps its own new rows.
 */
const STEPS: ReadonlyArray<[string, (tx: Tx, slug: string, before: Date) => Promise<{ count: number }>]> = [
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
  ["AgentProject.agentBotId", (tx, slug, before) => tx.agentProject.updateMany({
    where: { agentBotId: slug, updatedAt: { lt: before } }, data: { agentBotId: null } })],
];

/** Remove or detach every row naming `slug` from before `before`, in one transaction; counts by column. */
export async function removeDeletedBotRows(
  db: Pick<PrismaClient, "$transaction">,
  slug: string,
  before: Date,
): Promise<DeletedBotCounts> {
  return db.$transaction(async (tx) => {
    const counts: DeletedBotCounts = {};
    for (const [column, step] of STEPS) {
      const { count } = await step(tx, slug, before);
      if (count) counts[column] = count;
    }
    return counts;
  });
}

/** For the test: the columns STEPS handles. */
export const HANDLED_COLUMNS: readonly string[] = STEPS.map(([column]) => column);
