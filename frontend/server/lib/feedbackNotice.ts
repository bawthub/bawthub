/**
 * TASK-4007: new feedback goes to a coordinator by itself.
 *
 * A route that saves feedback worth telling stores `details.notice` in the same
 * write, then calls `sendFeedbackNotice`. The notice is one durable delivery to
 * a holder of the `coordinate` capability, shown as System (like a monitor
 * wake). The bot and text are frozen on the row before the first attempt, so a
 * retry is the same delivery; an accepted one removes the notice. The monitor
 * writer's sweep retries what llm-bawt couldn't take.
 */
import { randomUUID } from "node:crypto";
import type { Feedback } from "@prisma/client";
import { isDownReason, REASON_LABEL } from "../../src/lib/avatarClipReview";
import { BROWSER_CHECK_ENTITY_ID } from "./auth/browserCheck";
import { resolveLlmUrl } from "./llmUrl";
import { fetchHolders, pickHolder, type AvailableBot } from "./monitorWakes";
import { prisma } from "./prisma";
import { submitTaskDispatchDelivery, type TaskDispatchDeliveryRequest, type TaskDispatchSubmission } from "./taskDispatchDelivery";

/** `details.notice`: owed until llm-bawt accepts it. botId and message are set at the first attempt. */
export type FeedbackNotice = { triggerMessageId: string; botId?: string; message?: string };

/** What the user said, as far as a coordinator is concerned. */
export type FeedbackContent = { text: string; rating: string | null; reasons: string[]; imageAssetId: string | null };

const contentKey = (c: FeedbackContent) => JSON.stringify([c.text, c.rating, [...c.reasons].sort(), c.imageAssetId]);

/**
 * Whether this save says something a coordinator hasn't been told. A plain
 * thumbs up isn't news, nor is saving the same feedback again, nor a bot's own
 * UI check (the browser-check account).
 */
export function feedbackIsNews(userId: string, next: FeedbackContent, prev: FeedbackContent | null = null): boolean {
  if (userId === BROWSER_CHECK_ENTITY_ID) return false;
  if (next.rating === "up" && !next.text && !next.imageAssetId) return false;
  return !prev || contentKey(prev) !== contentKey(next);
}

export const newFeedbackNotice = (): FeedbackNotice => ({ triggerMessageId: randomUUID() });

export function feedbackNotice(details: unknown): FeedbackNotice | null {
  const notice = (details as { notice?: Partial<FeedbackNotice> } | null)?.notice;
  return typeof notice?.triggerMessageId === "string" ? (notice as FeedbackNotice) : null;
}

export function feedbackMessage(row: Feedback): string {
  const d = (row.details ?? {}) as { slot?: string; speed?: number; reasons?: string[]; recording?: { url?: string | null } };
  const reasons = (d.reasons ?? []).map((r) => (isDownReason(r) ? REASON_LABEL[r] : r));
  return [
    `[Feedback] From ${row.userId} on ${row.page}`,
    ...(row.text ? [`Text: ${row.text}`] : []),
    ...(row.rating ? [`Rating: thumbs ${row.rating}`] : []),
    ...(reasons.length ? [`Reasons: ${reasons.join(", ")}`] : []),
    ...(row.subjectId ? [`Clip: ${row.subjectLabel ?? row.subjectId} (${row.subjectId})${d.slot ? `, ${d.slot}` : ""}${d.speed ? `, speed ${d.speed}` : ""}`] : []),
    ...(row.subjectScope ? [`Model: ${row.subjectScope}`] : []),
    ...(row.imageAssetId ? [`Screenshot: ${row.imageAssetId}`] : []),
    ...(d.recording?.url ? [`Motion recording: bh api get ${d.recording.url}`] : []),
    `Feedback id: ${row.id}`,
    `Fix it or hand it to someone who can. When it is fixed, close it with: bh api patch /api/feedback/${row.id} status=fixed fixNote="what changed and where"`,
    "This is an automated system notice; there is no sender to reply to.",
  ].join("\n");
}

type Deps = {
  submit?: (req: TaskDispatchDeliveryRequest) => Promise<TaskDispatchSubmission>;
  holders?: (capability: string) => Promise<AvailableBot[]>;
};

/** Send the notice this row owes, if any. Never rejects; a failure is left for the sweep. */
export async function sendFeedbackNotice(id: string, deps: Deps = {}): Promise<void> {
  try {
    const row = await prisma.feedback.findUnique({ where: { id } });
    const owed = row && feedbackNotice(row.details);
    if (!row || !owed) return;
    const trigger = owed.triggerMessageId;
    let { botId, message } = owed;
    if (!botId || !message) {
      botId = pickHolder(await (deps.holders ?? fetchHolders)("coordinate")) ?? undefined;
      if (!botId) throw new Error("no available bot holds coordinate");
      message = feedbackMessage(row);
      const frozen = JSON.stringify({ triggerMessageId: trigger, botId, message });
      // Only one sender freezes it; a newer edit has replaced the trigger and sends its own.
      const claimed = await prisma.$executeRaw`
        UPDATE "Feedback" SET "details" = jsonb_set("details", '{notice}', ${frozen}::jsonb)
        WHERE "id" = ${id} AND "details"->'notice'->>'triggerMessageId' = ${trigger} AND "details"->'notice'->>'botId' IS NULL`;
      if (!claimed) return;
    }
    const submit = deps.submit ?? (async (req) => submitTaskDispatchDelivery(await resolveLlmUrl(), req));
    const result = await submit({ botId, userId: row.userId, triggerMessageId: trigger, message, origin: "manual", systemNotice: true });
    if (result.kind === "queued") {
      await prisma.$executeRaw`
        UPDATE "Feedback" SET "details" = "details" - 'notice'
        WHERE "id" = ${id} AND "details"->'notice'->>'triggerMessageId' = ${trigger}`;
      return;
    }
    if (result.kind !== "uncertain") {
      // Refused before admission, so the next attempt may pick another bot.
      await prisma.$executeRaw`
        UPDATE "Feedback" SET "details" = jsonb_set("details", '{notice}', ${JSON.stringify({ triggerMessageId: trigger })}::jsonb)
        WHERE "id" = ${id} AND "details"->'notice'->>'triggerMessageId' = ${trigger}`;
    }
    throw new Error(result.kind === "not_durable" ? `${botId} has no durable agent turn` : result.reason.slice(0, 300));
  } catch (error) {
    console.warn(`[feedback] ${id} not delivered yet: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Retry notices still owed on open feedback. The first minute belongs to the request that saved it. */
export async function sweepFeedbackNotices(deps: Deps = {}, now = new Date()): Promise<void> {
  const at = (msAgo: number) => new Date(now.getTime() - msAgo);
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Feedback"
    WHERE "status" = 'open' AND jsonb_exists("details", 'notice')
      AND "updatedAt" BETWEEN ${at(7 * 86_400_000)} AND ${at(60_000)}
    ORDER BY "createdAt" LIMIT 20`;
  for (const { id } of rows) await sendFeedbackNotice(id, deps);
}
