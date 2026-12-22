/**
 * TASK-3655: a person's hand-edited version of a model's clip, played instead
 * of the original (which is never changed, so deleting the override reverts).
 *
 *   GET    /api/avatar/clip-overrides?model=<modelPath>   the model's overrides
 *   PUT    /api/avatar/clip-overrides   {modelPath, clipId, clipLabel?, animation, edits[]}
 *          saves it and logs what changed as Feedback (subjectKind avatar_clip,
 *          details.kind "pose_edit": time, bone, rotation before and after) so a bot
 *          can fix the source from the exact frames and joints the person moved.
 *   DELETE /api/avatar/clip-overrides?model=<modelPath>&clip=<clipId>   revert
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { prisma } from "../lib/prisma";
import { publishFeedbackChanged } from "../lib/taskWrites/publish";
import { boundUser } from "../lib/identity/requestUser";
import { isPoseBone, parsePoseAnimation, type Quat } from "../../src/lib/avatarPoseAnimation";

export const avatarClipOverrideRoutes = new Hono<AppEnv>();

const MAX_EDITS = 2000;

export interface PoseEdit { t: number; bone: string; before: Quat; after: Quat }

const isQuat = (q: unknown): q is Quat => Array.isArray(q) && q.length === 4 && q.every((v) => typeof v === "number" && Number.isFinite(v));

function parseEdits(raw: unknown, duration: number): PoseEdit[] | string {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_EDITS) return `edits must be a list of at most ${MAX_EDITS}`;
  const out: PoseEdit[] = [];
  for (const e of raw as Record<string, unknown>[]) {
    if (typeof e?.t !== "number" || !Number.isFinite(e.t) || e.t < 0 || e.t > duration || typeof e.bone !== "string" || !isPoseBone(e.bone) || !isQuat(e.before) || !isQuat(e.after)) {
      return "each edit needs t (within the clip's duration), bone, before and after";
    }
    out.push({ t: e.t, bone: e.bone, before: e.before, after: e.after });
  }
  return out;
}

/** One line a person or bot can scan: which joints moved, when. */
export function editSummary(label: string, edits: PoseEdit[]): string {
  if (!edits.length) return `Edited ${label} in the pose editor`;
  const bones = [...new Set(edits.map((e) => e.bone))];
  const times = [...new Set(edits.map((e) => e.t.toFixed(2)))];
  return `Edited ${label} in the pose editor: ${bones.join(", ")} at ${times.slice(0, 6).join(", ")}${times.length > 6 ? "…" : ""} s`;
}

avatarClipOverrideRoutes.get("/api/avatar/clip-overrides", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const model = c.req.query("model");
  if (!model) return c.json({ error: "model is required" }, 400);
  const rows = await prisma.avatarClipOverride.findMany({ where: { modelPath: model }, orderBy: { clipId: "asc" } });
  return c.json({ overrides: rows.map((r) => ({ clipId: r.clipId, animation: r.animation, updatedAt: r.updatedAt.toISOString() })) });
});

avatarClipOverrideRoutes.put("/api/avatar/clip-overrides", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const b = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const modelPath = typeof b?.modelPath === "string" ? b.modelPath : "";
  const clipId = typeof b?.clipId === "string" ? b.clipId : "";
  if (!modelPath || !clipId) return c.json({ error: "modelPath and clipId are required" }, 400);
  const anim = parsePoseAnimation(b?.animation);
  if (typeof anim === "string") return c.json({ error: anim }, 400);
  const edits = parseEdits(b?.edits, anim.duration);
  if (typeof edits === "string") return c.json({ error: edits }, 400);
  const label = typeof b?.clipLabel === "string" && b.clipLabel.trim() ? b.clipLabel.trim().slice(0, 120) : clipId;
  const animation = { ...anim, interp: "linear" } as unknown as object;
  const { saved: row, fb } = await prisma.$transaction(async (tx) => {
    const saved = await tx.avatarClipOverride.upsert({
      where: { modelPath_clipId: { modelPath, clipId } },
      create: { modelPath, clipId, animation },
      update: { animation },
    });
    const fb = await tx.feedback.create({
      data: {
        text: editSummary(label, edits), page: "/avatar", userId: user,
        subjectKind: "avatar_clip", subjectScope: modelPath, subjectId: clipId, subjectLabel: label,
        details: { kind: "pose_edit", overrideId: saved.id, edits } as unknown as object,
      },
    });
    return { saved, fb };
  });
  void publishFeedbackChanged(user, { item: fb });
  return c.json({ clipId: row.clipId, animation: row.animation, updatedAt: row.updatedAt.toISOString() });
});

avatarClipOverrideRoutes.delete("/api/avatar/clip-overrides", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const model = c.req.query("model"), clip = c.req.query("clip");
  if (!model || !clip) return c.json({ error: "model and clip are required" }, 400);
  await prisma.avatarClipOverride.deleteMany({ where: { modelPath: model, clipId: clip } });
  return c.json({ ok: true });
});
