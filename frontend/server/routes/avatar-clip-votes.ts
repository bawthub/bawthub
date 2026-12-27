/**
 * TASK-3589: thumbs up/down on avatar animation clips.
 * TASK-3646: stored as Feedback rows (subjectKind "avatar_clip"); this route keeps
 * the clip-vote shape so the avatar UI and bots reading votes are unchanged.
 *
 *   POST /api/avatar/clip-votes            {modelPath, clipId, clipLabel, slot, speed, verdict, reasons, note?, spokenText?, botSlug?, imageAssetId?}
 *                                          (a second vote by the same person on the clip edits the first)
 *   GET  /api/avatar/clip-votes?modelPath= the model's votes, newest first (review list); &mine=1 for the caller's own
 *   PUT  /api/avatar/clip-tuning           {modelPath, clipId, vetoedSlots, speed} undo from the review list
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { prisma } from "../lib/prisma";
import { boundUser, requestUserIsAdmin } from "../lib/identity/requestUser";
import { publishAvatarClipTuningChanged, publishFeedbackChanged } from "../lib/taskWrites/publish";
import { feedbackIsNews, feedbackNotice, newFeedbackNotice, sendFeedbackNotice, type FeedbackNotice } from "../lib/feedbackNotice";
import { upsertClipTuning } from "./avatar-motion";
import { applyVoteEdit, isClipSlot, parseVote, SPEED_MAX, SPEED_MIN, type ClipTuning } from "../../src/lib/avatarClipReview";

const CLIP = "avatar_clip";
type FeedbackRow = Awaited<ReturnType<typeof prisma.feedback.create>>;
interface ClipDetails { slot?: string; speed?: number; reasons?: string[]; spokenText?: string; decisionId?: string; speedStepped?: boolean; notice?: FeedbackNotice }

/** A clip Feedback row in the old vote shape. */
export function feedbackToVote(r: FeedbackRow) {
  const d = (r.details ?? {}) as ClipDetails;
  return {
    id: r.id, modelPath: r.subjectScope ?? "", clipId: r.subjectId ?? "", clipLabel: r.subjectLabel ?? "",
    slot: d.slot ?? "idle", speed: d.speed ?? 1, verdict: r.rating ?? "up", reasons: d.reasons ?? [],
    note: r.text || null, spokenText: d.spokenText ?? null, decisionId: d.decisionId ?? null,
    imageAssetId: r.imageAssetId, speedStepped: d.speedStepped ?? false, botSlug: r.botSlug, userId: r.userId,
    status: r.status, fixNote: r.fixNote, createdAt: r.createdAt,
  };
}

export const avatarClipVoteRoutes = new Hono<AppEnv>();

avatarClipVoteRoutes.post("/api/avatar/clip-votes", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const vote = parseVote(await c.req.json().catch(() => null));
  if (typeof vote === "string") return c.json({ error: vote }, 400);
  // The vote and its effect on the clip's tuning (TASK-3590's table) commit together.
  const { row, raw, tuning, changed } = await prisma.$transaction(async (tx) => {
    // Serialize one person's votes on one clip, so two tabs can't both insert a first vote.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`clip-vote:${user}:${vote.modelPath}:${vote.clipId}`}))`;
    // TASK-3639: one vote per person per clip; voting again edits it.
    // Rated rows only: the pose editor logs its saves on the same clip.
    const prevRow = await tx.feedback.findFirst({
      where: { userId: user, subjectKind: CLIP, subjectScope: vote.modelPath, subjectId: vote.clipId, rating: { not: null } }, orderBy: { createdAt: "desc" },
    });
    const prev = prevRow && feedbackToVote(prevRow);
    // TASK-4007: tell a coordinator what's new. Saving the same vote again keeps a notice still owed.
    const said = { text: vote.note ?? "", rating: vote.verdict, reasons: vote.reasons, imageAssetId: vote.imageAssetId ?? null };
    const lastSaid = prev && { text: prev.note ?? "", rating: prev.verdict, reasons: prev.reasons, imageAssetId: prev.imageAssetId };
    const news = feedbackIsNews(user, said, lastSaid);
    const same = !!lastSaid && !news && feedbackIsNews(user, said);
    const notice = news ? newFeedbackNotice() : same ? feedbackNotice(prevRow?.details) : null;
    const details: ClipDetails = {
      slot: vote.slot, speed: vote.speed, reasons: vote.reasons, speedStepped: prev?.speedStepped ?? false,
      ...(vote.spokenText ? { spokenText: vote.spokenText } : {}), ...(vote.decisionId ? { decisionId: vote.decisionId } : {}),
      ...(notice ? { notice } : {}),
    };
    const data = {
      // Something new about a clip already marked done is open again.
      ...(news ? { status: "open", doneAt: null } : {}),
      subjectLabel: vote.clipLabel, rating: vote.verdict, text: vote.note ?? "",
      botSlug: vote.botSlug ?? null, imageAssetId: vote.imageAssetId ?? null,
    };
    let row = prevRow
      ? await tx.feedback.update({ where: { id: prevRow.id }, data: { ...data, details: details as object } })
      : await tx.feedback.create({ data: {
          ...data, details: details as object, page: "/avatar", subjectKind: CLIP,
          subjectScope: vote.modelPath, subjectId: vote.clipId, userId: user,
        } });
    const key = { modelPath: vote.modelPath, clipId: vote.clipId };
    const existing = await tx.avatarClipTuning.findUnique({ where: { modelPath_clipId: key } });
    const before: ClipTuning = { vetoedSlots: (existing?.vetoedSlots ?? []).filter(isClipSlot), speed: existing?.speed ?? 1 };
    const { tuning: after, speedStepped } = applyVoteEdit(before, prev && {
      // Rows from before the column existed: a single speed reason means it stepped.
      speedStepped: prev.speedStepped || (prev.verdict === "down" && prev.reasons.includes("too_fast") !== prev.reasons.includes("too_slow")),
    }, vote);
    if (speedStepped !== (prev?.speedStepped ?? false)) {
      row = await tx.feedback.update({ where: { id: row.id }, data: { details: { ...details, speedStepped } as object } });
    }
    const changed = after.speed !== before.speed || after.vetoedSlots.length !== before.vetoedSlots.length;
    if (changed) {
      await upsertClipTuning(tx, vote.modelPath, vote.clipId, after);
    }
    return { row: feedbackToVote(row), raw: row, tuning: after, changed };
  });
  void publishFeedbackChanged(user, { item: raw });
  void sendFeedbackNotice(raw.id);
  if (changed) {
    void publishAvatarClipTuningChanged({
      _type: "avatar_clip_tuning_changed", user_id: user, at: Date.now(),
      modelPath: vote.modelPath, clipId: vote.clipId, vetoedSlots: tuning.vetoedSlots, speed: tuning.speed,
    });
  }
  return c.json({ vote: row, tuning }, 201);
});

avatarClipVoteRoutes.get("/api/avatar/clip-votes", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const modelPath = c.req.query("modelPath")?.trim();
  if (!modelPath) return c.json({ error: "modelPath is required" }, 400);
  // ?mine=1: only the caller's votes (the clip bar's "already voted" mark, TASK-3639).
  // Votes are feedback, so a non-admin always gets only their own (TASK-4321).
  const own = c.req.query("mine") === "1" || !requestUserIsAdmin(c);
  const rows = await prisma.feedback.findMany({
    where: { subjectKind: CLIP, subjectScope: modelPath, ...(own ? { userId: user } : {}) },
    orderBy: { createdAt: "desc" }, take: 500,
  });
  return c.json({ votes: rows.map(feedbackToVote) });
});

/** Undo from the review list: set a clip's vetoed slots and speed outright. */
avatarClipVoteRoutes.put("/api/avatar/clip-tuning", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const b = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const modelPath = typeof b?.modelPath === "string" ? b.modelPath.trim() : "";
  const clipId = typeof b?.clipId === "string" ? b.clipId.trim() : "";
  if (!modelPath || !clipId || modelPath.length > 300 || clipId.length > 120) return c.json({ error: "modelPath and clipId are required" }, 400);
  if (!Array.isArray(b?.vetoedSlots) || !b.vetoedSlots.every(isClipSlot)) return c.json({ error: "vetoedSlots is invalid" }, 400);
  const speed = typeof b?.speed === "number" && b.speed >= SPEED_MIN && b.speed <= SPEED_MAX ? b.speed : null;
  if (speed == null) return c.json({ error: "speed is out of range" }, 400);
  const vetoedSlots = [...new Set(b.vetoedSlots)];
  await prisma.$transaction((tx) => upsertClipTuning(tx, modelPath, clipId, { vetoedSlots, speed }));
  void publishAvatarClipTuningChanged({ _type: "avatar_clip_tuning_changed", user_id: user, at: Date.now(), modelPath, clipId, vetoedSlots, speed });
  return c.json({ modelPath, clipId, vetoedSlots, speed });
});
