/**
 * Avatar motion selector storage (TASK-3590).
 *
 *   GET  /api/avatar/clip-tuning?model=<modelPath>   the model's clip tuning rows (vetoed slots, speed)
 *   POST /api/avatar/motion-decisions                 {modelPath, decisions: MotionDecision[]} append to the decision log
 *
 * Tuning is written by the votes route (TASK-3589) through upsertClipTuning,
 * in the same transaction as the vote. The decision log is what stage 2
 * trains on; rows older than DECISION_KEEP_DAYS are pruned as new ones arrive.
 */
import { Hono } from "hono";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { CLIP_SLOTS, isClipSlot, type ClipTuning, type ClipTuningRow, type MotionDecision } from "../../src/lib/avatarClipTuning";

export const DECISION_KEEP_DAYS = 30;
/** Most decisions one request may append. */
export const DECISION_BATCH_MAX = 200;
const MODEL_PATH = /^\/[\w ./-]{1,300}$/;
const ID = /^[\w .@#:-]{1,120}$/;

type Db = Pick<PrismaClient, "avatarClipTuning" | "avatarMotionDecision">;
type Tx = Pick<Prisma.TransactionClient, "avatarClipTuning">;

export function isModelPath(v: unknown): v is string {
  return typeof v === "string" && MODEL_PATH.test(v) && !v.includes("..");
}

/** Write one clip's tuning (used by the votes route inside its transaction). */
export async function upsertClipTuning(tx: Tx, modelPath: string, clipId: string, tuning: ClipTuning): Promise<ClipTuningRow> {
  const vetoedSlots = CLIP_SLOTS.filter((s) => tuning.vetoedSlots.includes(s));
  const row = await tx.avatarClipTuning.upsert({
    where: { modelPath_clipId: { modelPath, clipId } },
    create: { modelPath, clipId, vetoedSlots, speed: tuning.speed },
    update: { vetoedSlots, speed: tuning.speed },
  });
  return toRow(row);
}

function toRow(r: { modelPath: string; clipId: string; vetoedSlots: string[]; speed: number }): ClipTuningRow {
  return { modelPath: r.modelPath, clipId: r.clipId, vetoedSlots: r.vetoedSlots.filter(isClipSlot), speed: r.speed };
}

/** A clean decision, or null when the client sent something else. */
export function parseDecision(v: unknown): MotionDecision | null {
  const d = (v ?? {}) as Record<string, unknown>;
  const str = (x: unknown, max: number) => (typeof x === "string" && x.length <= max ? x : null);
  // Epoch ms a Date can hold and a person could have produced (2020..2200).
  const at = typeof d.at === "number" && d.at >= 1_577_836_800_000 && d.at <= 7_258_118_400_000 ? d.at : null;
  const id = typeof d.id === "string" && /^[\w-]{1,64}$/.test(d.id) ? d.id : null;
  const p = typeof d.p === "number" && d.p >= 0 && d.p <= 1 ? d.p : null;
  const choice = str(d.choice, 120);
  const why = str(d.why, 300);
  if (at === null || !id || p === null || !choice || why === null || !isClipSlot(d.slot) || (d.kind !== "clip" && d.kind !== "mixin")) return null;
  const speed = typeof d.speed === "number" && Number.isFinite(d.speed) ? d.speed : 1;
  const top = Array.isArray(d.top)
    ? d.top.slice(0, 64).flatMap((t) => {
      const e = (t ?? {}) as Record<string, unknown>;
      return typeof e.id === "string" && e.id.length <= 120 && typeof e.score === "number" && Number.isFinite(e.score) ? [{ id: e.id, score: e.score }] : [];
    })
    : [];
  let signals: Record<string, string | number> | undefined;
  if (d.signals && typeof d.signals === "object" && !Array.isArray(d.signals)) {
    signals = {};
    for (const [k, val] of Object.entries(d.signals as Record<string, unknown>).slice(0, 12)) {
      if (k.length > 40) continue;
      if (typeof val === "number" && Number.isFinite(val)) signals[k] = val;
      else if (typeof val === "string") signals[k] = val.slice(0, 200);
    }
  }
  return { id, at, kind: d.kind, slot: d.slot, choice, speed, why, p, top, ...(signals ? { signals } : {}) };
}

export function createAvatarMotionRoutes(db: () => Db = () => prisma, random = Math.random) {
  const app = new Hono();

  app.get("/api/avatar/clip-tuning", async (c) => {
    const model = c.req.query("model");
    if (!isModelPath(model)) return c.json({ error: "model is required" }, 400);
    const rows = await db().avatarClipTuning.findMany({ where: { modelPath: model }, orderBy: { clipId: "asc" } });
    return c.json({ rows: rows.map(toRow) });
  });

  app.post("/api/avatar/motion-decisions", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { modelPath?: unknown; decisions?: unknown } | null;
    if (!body || !isModelPath(body.modelPath)) return c.json({ error: "modelPath is required" }, 400);
    if (!Array.isArray(body.decisions) || body.decisions.length > DECISION_BATCH_MAX) {
      return c.json({ error: `decisions must be a list of at most ${DECISION_BATCH_MAX}` }, 400);
    }
    const modelPath = body.modelPath;
    const clean = body.decisions.map(parseDecision).filter((d): d is MotionDecision => !!d && ID.test(d.choice));
    if (clean.length) {
      await db().avatarMotionDecision.createMany({
        skipDuplicates: true,
        data: clean.map((d) => ({
          decisionId: d.id, p: d.p, modelPath, at: new Date(d.at), kind: d.kind, slot: d.slot, choice: d.choice, speed: d.speed, why: d.why,
          top: d.top as Prisma.InputJsonValue, ...(d.signals ? { signals: d.signals as Prisma.InputJsonValue } : {}),
        })),
      });
      // Prune now and then rather than on every batch.
      if (random() < 0.05) {
        await db().avatarMotionDecision.deleteMany({ where: { at: { lt: new Date(Date.now() - DECISION_KEEP_DAYS * 86_400_000) } } });
      }
    }
    return c.json({ stored: clean.length, dropped: body.decisions.length - clean.length });
  });

  return app;
}

export const avatarMotionRoutes = createAvatarMotionRoutes();
