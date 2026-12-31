/**
 * Bell history for phone pushes (TASK-2002).
 *
 * llm-bawt's `notify_user` posts here after a push reaches Home Assistant, so
 * the notification center doubles as the push history. Internal port only
 * (service-authenticated); one entry per push id, and a retry leaves the
 * existing entry (and its read state) untouched.
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { prisma } from "../lib/prisma";
import { parsePushNotification } from "../lib/pushNotifications";
import { parsePlaygroundNotification, parsePlaygroundRemoval } from "../lib/playgroundNotifications";
import { parseOpsNotification } from "../lib/opsNotifications";
import { defaultNotificationRecipients } from "../lib/notificationRecipients";
import { MAX_EVENT_ITEMS, publishNotificationRows } from "../lib/notificationEvents";
import { restoreRevisedLookAt } from "../lib/lookAtStore";

export const internalPushNotificationRoutes = new Hono<AppEnv>();

internalPushNotificationRoutes.post("/internal/notifications/push", async (c) => {
  const parsed = parsePushNotification(await c.req.json().catch(() => null));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  try {
    const { entityId, turnId, ...content } = parsed;
    await prisma.botReplyNotification.upsert({
      where: { entityId_turnId: { entityId, turnId } },
      create: { entityId, turnId, ...content },
      update: {},
    });
    await publishNotificationRows(entityId, { turnIds: [turnId] });
    return c.json({ ok: true });
  } catch (err) {
    // No push text in logs.
    console.error("POST /internal/notifications/push error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Failed to record push" }, 500);
  }
});

// TASK-1183: an opted-in operation's job start or finish. One entry per job
// and phase per recipient; a resend leaves the entry and its read state alone.
// A job with no caller user goes to the shared default recipients. 503 while
// they can't be read (llm-bawt retries); 422 when there is nobody to tell.
internalPushNotificationRoutes.post("/internal/notifications/ops", async (c) => {
  const parsed = parseOpsNotification(await c.req.json().catch(() => null));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  const { userId, turnId, ...content } = parsed;
  let recipients: string[];
  if (userId) {
    recipients = [userId];
  } else {
    try {
      recipients = await defaultNotificationRecipients();
    } catch (err) {
      console.error("POST /internal/notifications/ops: no recipients:", err instanceof Error ? err.name : "unknown");
      return c.json({ error: "user directory unavailable" }, 503);
    }
    if (recipients.length === 0) return c.json({ error: "no recipient for an ops entry without a user" }, 422);
  }
  try {
    for (const entityId of recipients) {
      await prisma.botReplyNotification.upsert({
        where: { entityId_turnId: { entityId, turnId } },
        create: { entityId, turnId, ...content },
        update: {},
      });
    }
    for (const entityId of recipients) await publishNotificationRows(entityId, { turnIds: [turnId] });
    return c.json({ ok: true, recorded: recipients.length });
  } catch (err) {
    console.error("POST /internal/notifications/ops error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Failed to record ops entry" }, 500);
  }
});

// TASK-2190: one bell entry per Playground artifact, linking to the page. A
// retry upserts on the artifact id, so it never adds a second entry. A new
// version adds none either: it puts the item back in Look at (TASK-4144).
internalPushNotificationRoutes.post("/internal/notifications/playground", async (c) => {
  const parsed = parsePlaygroundNotification(await c.req.json().catch(() => null));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  try {
    const { entityId, turnId, revision, ...content } = parsed;
    if (revision > 1) {
      await restoreRevisedLookAt(entityId, content.metadata.artifactId);
      return c.json({ ok: true });
    }
    await prisma.botReplyNotification.upsert({
      where: { entityId_turnId: { entityId, turnId } },
      create: { entityId, turnId, ...content },
      update: {},
    });
    await publishNotificationRows(entityId, { turnIds: [turnId] });
    return c.json({ ok: true });
  } catch (err) {
    console.error("POST /internal/notifications/playground error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Failed to record artifact" }, 500);
  }
});

// TASK-4997: an item in Trash or deleted forever has nothing to open, so its
// entry goes. Asking again about one already removed changes nothing.
internalPushNotificationRoutes.post("/internal/notifications/playground/remove", async (c) => {
  const parsed = parsePlaygroundRemoval(await c.req.json().catch(() => null));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  const { entityId, turnIds } = parsed;
  try {
    const where = { entityId, turnId: { in: turnIds } };
    const rows = await prisma.botReplyNotification.findMany({ where, select: { id: true } });
    const ids = rows.map((row) => row.id);
    await prisma.botReplyNotification.deleteMany({ where: { id: { in: ids } } });
    for (let i = 0; i < ids.length; i += MAX_EVENT_ITEMS) {
      await publishNotificationRows(entityId, { removed: ids.slice(i, i + MAX_EVENT_ITEMS) });
    }
    return c.json({ ok: true, removed: ids.length });
  } catch (err) {
    console.error("POST /internal/notifications/playground/remove error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Failed to remove artifact entries" }, 500);
  }
});
