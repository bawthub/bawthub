/**
 * TASK-3589: thumbs up/down on avatar animation clips.
 *
 *   POST /api/avatar/clip-votes            {modelPath, clipId, clipLabel, slot, speed, verdict, reasons, note?, spokenText?, botSlug?}
 *   GET  /api/avatar/clip-votes?modelPath= the model's votes, newest first (review list)
 *   PUT  /api/avatar/clip-tuning           {modelPath, clipId, vetoedSlots, speed} undo from the review list
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { prisma } from "../lib/prisma";
import { boundUser } from "../lib/identity/requestUser";
import { publishAvatarClipTuningChanged } from "../lib/taskWrites/publish";
import { upsertClipTuning } from "./avatar-motion";
import { applyVote, isClipSlot, parseVote, SPEED_MAX, SPEED_MIN, type ClipTuning } from "../../src/lib/avatarClipReview";

export const avatarClipVoteRoutes = new Hono<AppEnv>();

avatarClipVoteRoutes.post("/api/avatar/clip-votes", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const vote = parseVote(await c.req.json().catch(() => null));
  if (typeof vote === "string") return c.json({ error: vote }, 400);
  // The vote and its effect on the clip's tuning (TASK-3590's table) commit together.
  const { row, tuning, changed } = await prisma.$transaction(async (tx) => {
    const row = await tx.avatarClipVote.create({ data: { ...vote, userId: user } });
    const key = { modelPath: vote.modelPath, clipId: vote.clipId };
    const existing = await tx.avatarClipTuning.findUnique({ where: { modelPath_clipId: key } });
    const before: ClipTuning = { vetoedSlots: (existing?.vetoedSlots ?? []).filter(isClipSlot), speed: existing?.speed ?? 1 };
    const after = applyVote(before, vote);
    const changed = after.speed !== before.speed || after.vetoedSlots.length !== before.vetoedSlots.length;
    if (changed) {
      await upsertClipTuning(tx, vote.modelPath, vote.clipId, after);
    }
    return { row, tuning: after, changed };
  });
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
  const votes = await prisma.avatarClipVote.findMany({
    where: { modelPath }, orderBy: { createdAt: "desc" }, take: 500,
  });
  return c.json({ votes });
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
