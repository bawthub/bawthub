/**
 * TASK-3646: the general feedback list. One line of feedback from anywhere in
 * the app: text, done or not, the page it was given on, an optional screenshot,
 * and optionally what it is about (an avatar clip, with its thumbs rating).
 *
 *   GET    /api/feedback?page=&subjectKind=&subjectScope=&subjectId=&status=open|done&mine=1
 *                         newest first; every filter optional; bots may read it too.
 *                         Anyone but an admin or a bot reads and changes only their own (TASK-4321).
 *   POST   /api/feedback  {text, page, imageAssetId?}  (the Feedback button)
 *   PATCH  /api/feedback/:id {text?, status?: open|fixed|done, fixNote?}
 *     fixed needs a fixNote (what changed and where) and closes the item as done
 *     (TASK-4007). It is the one write open to a verified bot.
 *   DELETE /api/feedback/:id  (your own, or any for an admin)
 *
 * New feedback is also sent to a coordinator (lib/feedbackNotice.ts).
 *
 *   POST   /api/feedback/motion-recordings {text?, page, clip?, recording}  (avatar "Save last 10 s")
 *   GET    /api/feedback/:id/motion-recording  the recording's JSON dump
 *
 * Thumbs on an avatar clip write here through /api/avatar/clip-votes, which
 * also applies the vote to the clip's tuning.
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "../lib/env";
import { prisma } from "../lib/prisma";
import { boundUser, requestUserIsAdmin } from "../lib/identity/requestUser";
import { verifiedServiceCaller } from "../lib/identity/serviceCaller";
import { feedbackIsNews, newFeedbackNotice, sendFeedbackNotice } from "../lib/feedbackNotice";
import { publishFeedbackChanged } from "../lib/taskWrites/publish";

export const feedbackRoutes = new Hono<AppEnv>();

const TEXT_MAX = 4000;
const PAGE_MAX = 300;
const ASSET_RE = /^ma_[A-Za-z0-9]{10,40}$/;

/** What a row can hold; "fixed" is only a request (see PATCH). */
const STATUSES = new Set(["open", "done"]);

function str(v: unknown, max: number): string | null {
  return typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null;
}

/** The bot calling through the llm-bawt relay, which carries no user. */
function callingBot(c: Context): string | null {
  const caller = verifiedServiceCaller(c);
  return caller?.kind === "bot" ? caller.botId : null;
}

/** Whose feedback this request may reach: every row for an admin or a bot, else the person's own. */
function readable(c: Context, user: string): { userId?: string } {
  return callingBot(c) || requestUserIsAdmin(c) ? {} : { userId: user };
}

feedbackRoutes.get("/api/feedback", async (c) => {
  const user = callingBot(c) ?? boundUser(c);
  if (user instanceof Response) return user;
  const q = (k: string) => c.req.query(k)?.trim() || undefined;
  const status = q("status");
  const items = await prisma.feedback.findMany({
    where: {
      ...(q("page") ? { page: q("page") } : {}),
      ...(q("subjectKind") ? { subjectKind: q("subjectKind") } : {}),
      ...(q("subjectScope") ? { subjectScope: q("subjectScope") } : {}),
      ...(q("subjectId") ? { subjectId: q("subjectId") } : {}),
      ...(status && STATUSES.has(status) ? { status } : {}),
      ...(q("mine") === "1" ? { userId: user } : readable(c, user)),
    },
    orderBy: { createdAt: "desc" },
    take: 500,
  });
  return c.json({ items });
});

feedbackRoutes.post("/api/feedback", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const b = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const text = typeof b?.text === "string" && b.text.length <= TEXT_MAX ? b.text.trim() : null;
  const page = str(b?.page, PAGE_MAX);
  const imageAssetId = b?.imageAssetId == null ? null : (typeof b.imageAssetId === "string" && ASSET_RE.test(b.imageAssetId) ? b.imageAssetId : undefined);
  if (text == null || !page || !page.startsWith("/")) return c.json({ error: "text and page are required" }, 400);
  if (imageAssetId === undefined) return c.json({ error: "imageAssetId is invalid" }, 400);
  if (!text && !imageAssetId) return c.json({ error: "Write something or attach a screenshot" }, 400);
  const news = feedbackIsNews(user, { text, rating: null, reasons: [], imageAssetId });
  const item = await prisma.feedback.create({
    data: { text, page, imageAssetId, userId: user, ...(news ? { details: { notice: newFeedbackNotice() } } : {}) },
  });
  void publishFeedbackChanged(user, { item });
  if (news) void sendFeedbackNotice(item.id);
  return c.json({ item }, 201);
});

// ─── TASK-3657: avatar motion recordings ────────────────────────────────
// The viewer's "Save last 10 s" posts the recorder's dump; it is stored
// gzipped in blob storage and filed as a feedback item, so a bot fetches it by
// the item's id. The item's details.recording summarises it.

/** A 10 s dump at 240 fps is ~15 MB of JSON; refuse anything far beyond. */
const RECORDING_MAX_BYTES = 40 * 1024 * 1024;
export const MOTION_RECORDING_KIND = "avatar_motion_recording";
const recordingKey = (id: string) => `motion-recordings/${id}.json.gz`;

const recordingLimit = bodyLimit({
  maxSize: RECORDING_MAX_BYTES,
  onError: (c) => c.json({ error: "Recording is missing or too large" }, 413),
});

feedbackRoutes.post("/api/feedback/motion-recordings", recordingLimit, async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const raw = await c.req.text().catch(() => "");
  if (!raw) return c.json({ error: "Recording is missing or too large" }, 400);
  let b: Record<string, unknown> | null = null;
  try { b = JSON.parse(raw) as Record<string, unknown>; } catch { /* below */ }
  const rec = b?.recording as Record<string, unknown> | undefined;
  if (!rec || rec.format !== "bawthub.motion-recording/1" || typeof rec.frames !== "number") {
    return c.json({ error: "recording must be a bawthub.motion-recording/1 dump" }, 400);
  }
  const page = str(b?.page, PAGE_MAX);
  if (!page || !page.startsWith("/")) return c.json({ error: "page is required" }, 400);
  const text = (str(b?.text, TEXT_MAX) ?? "Motion recording");
  const clip = (b?.clip ?? null) as { clipId?: unknown; label?: unknown; slot?: unknown } | null;
  const model = str(rec.model, PAGE_MAX);
  const { gzipSync } = await import("node:zlib");
  const { getStorage } = await import("../lib/storage");
  const body = gzipSync(Buffer.from(JSON.stringify(rec)));
  const item = await prisma.feedback.create({
    data: {
      text, page, userId: user,
      subjectKind: MOTION_RECORDING_KIND,
      subjectScope: model,
      subjectId: str(clip?.clipId, PAGE_MAX),
      subjectLabel: str(clip?.label, PAGE_MAX),
      details: {
        recording: {
          frames: rec.frames, seconds: rec.seconds ?? null, fpsAvg: rec.fpsAvg ?? null,
          captureMsAvg: rec.captureMsAvg ?? null, captureMsMax: rec.captureMsMax ?? null,
          surface: (rec.surface ?? null) as object | null, slot: str(clip?.slot, 40),
          gzipBytes: body.length, url: null as string | null,
        },
      },
    },
  });
  try {
    await (await getStorage()).put(recordingKey(item.id), body, "application/gzip");
  } catch (err) {
    await prisma.feedback.delete({ where: { id: item.id } }).catch(() => undefined);
    return c.json({ error: `Storing the recording failed: ${err instanceof Error ? err.message : String(err)}` }, 503);
  }
  const url = `/api/feedback/${item.id}/motion-recording`;
  const details = item.details as { recording: Record<string, unknown> };
  const news = feedbackIsNews(user, { text, rating: null, reasons: [], imageAssetId: null });
  const saved = await prisma.feedback.update({
    where: { id: item.id },
    data: { details: { recording: { ...details.recording, url }, ...(news ? { notice: newFeedbackNotice() } : {}) } },
  });
  void publishFeedbackChanged(user, { item: saved });
  if (news) void sendFeedbackNotice(saved.id);
  return c.json({ item: saved }, 201);
});

/** The decoded dump (JSON). */
feedbackRoutes.get("/api/feedback/:id/motion-recording", async (c) => {
  // A verified bot (service token + X-Agent-Bot-Id, via the llm-bawt relay)
  // fetches recordings by id to debug motion; everyone else needs a user.
  const user = callingBot(c) ?? boundUser(c);
  if (user instanceof Response) return user;
  const id = c.req.param("id");
  const found = await prisma.feedback.findUnique({ where: { id, ...readable(c, user) }, select: { subjectKind: true } });
  if (!found || found.subjectKind !== MOTION_RECORDING_KIND) return c.json({ error: "Not found" }, 404);
  const { gunzipSync } = await import("node:zlib");
  const { getStorage, BlobNotFoundError } = await import("../lib/storage");
  try {
    const obj = await (await getStorage()).get(recordingKey(id));
    return new Response(new Uint8Array(gunzipSync(obj.body)), { headers: { "Content-Type": "application/json" } });
  } catch (err) {
    if (err instanceof BlobNotFoundError) return c.json({ error: "Recording file is missing" }, 404);
    throw err;
  }
});

feedbackRoutes.patch("/api/feedback/:id", async (c) => {
  const bot = callingBot(c);
  const user = bot ?? boundUser(c);
  if (user instanceof Response) return user;
  const b = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (bot && (b?.status !== "fixed" || b.text !== undefined)) {
    return c.json({ error: "A bot can only mark feedback fixed: {status: \"fixed\", fixNote}" }, 403);
  }
  const data: { text?: string; status?: string; fixNote?: string | null; fixedBy?: string | null; fixedAt?: Date | null; doneAt?: Date | null } = {};
  if (b?.text !== undefined) {
    if (typeof b.text !== "string" || b.text.length > TEXT_MAX) return c.json({ error: "text is invalid" }, 400);
    data.text = b.text.trim();
  }
  if (b?.status !== undefined) {
    if (typeof b.status !== "string" || !(b.status === "fixed" || STATUSES.has(b.status))) return c.json({ error: "status must be open, fixed or done" }, 400);
    data.status = b.status;
    if (b.status === "fixed") {
      const note = str(b.fixNote, TEXT_MAX);
      if (!note) return c.json({ error: "Marking fixed needs a fixNote: what changed and where" }, 400);
      data.status = "done";
      data.fixNote = note;
      data.fixedBy = user;
      data.fixedAt = data.doneAt = new Date();
    } else {
      // Reopening keeps the last fixNote as history.
      data.doneAt = b.status === "done" ? new Date() : null;
    }
  }
  if (!Object.keys(data).length) return c.json({ error: "Nothing to change" }, 400);
  const found = await prisma.feedback.findUnique({ where: { id: c.req.param("id"), ...readable(c, user) }, select: { id: true } });
  if (!found) return c.json({ error: "Not found" }, 404);
  const item = await prisma.feedback.update({ where: { id: found.id }, data });
  void publishFeedbackChanged(item.userId, { item });
  return c.json({ item });
});

feedbackRoutes.delete("/api/feedback/:id", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const id = c.req.param("id");
  const found = await prisma.feedback.findUnique({ where: { id }, select: { subjectKind: true, userId: true } });
  if (found && found.userId !== user && !requestUserIsAdmin(c)) {
    return c.json({ error: "Only the person who left this feedback or an admin can delete it" }, 403);
  }
  const { count } = await prisma.feedback.deleteMany({ where: { id } });
  if (!count) return c.json({ error: "Not found" }, 404);
  if (found) void publishFeedbackChanged(found.userId, { deletedId: id });
  if (found?.subjectKind === MOTION_RECORDING_KIND) {
    const { getStorage } = await import("../lib/storage");
    await (await getStorage()).delete(recordingKey(id)).catch(() => undefined);
  }
  return c.json({ ok: true });
});
