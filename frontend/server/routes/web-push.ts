/**
 * Web push (TASK-2812).
 *
 * Public port, signed-in user (under /api/notifications, which the edge
 * router already sends to BawtHub):
 * - GET    /api/notifications/web-push/public-key      the VAPID public key for PushManager.subscribe
 * - POST   /api/notifications/web-push/subscriptions   save this device's subscription (upsert by endpoint)
 * - DELETE /api/notifications/web-push/subscriptions   forget this device ({endpoint})
 * - POST   /api/notifications/web-push/test            push a test notification to the user's devices
 *
 * Internal port, service-authenticated:
 * - POST /internal/web-push/send         llm-bawt's notify_user channel; returns counts
 *
 * Quiet hours, rate limits and dedupe are llm-bawt's (notify.py); this only delivers.
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { prisma } from "../lib/prisma";
import { boundUser } from "../lib/identity/requestUser";
import { defaultNotificationRecipients } from "../lib/notificationRecipients";
import { isPushServiceEndpoint, loadVapid, pushToUsers, type PushMessage } from "../lib/webPush";

const USER_ID = /^[A-Za-z0-9_.@:-]{1,128}$/;
const KEY = /^[A-Za-z0-9_-]{8,256}={0,2}$/;
const TAG = /^[A-Za-z0-9_.:-]{1,80}$/;

export function isAppPath(value: unknown): value is string {
  return typeof value === "string" && value.length <= 2000 && value.startsWith("/")
    && !value.startsWith("//") && !/[\\\u0000-\u001f\u007f]/.test(value);
}

export function parseSubscription(raw: unknown):
  { endpoint: string; p256dh: string; auth: string } | { error: string } {
  const body = raw as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  const endpoint = body?.endpoint;
  if (typeof endpoint !== "string" || endpoint.length > 2048) return { error: "endpoint is required" };
  if (!isPushServiceEndpoint(endpoint)) return { error: "endpoint must be a browser push service" };
  const p256dh = body?.keys?.p256dh;
  const auth = body?.keys?.auth;
  if (typeof p256dh !== "string" || !KEY.test(p256dh) || typeof auth !== "string" || !KEY.test(auth)) {
    return { error: "keys.p256dh and keys.auth are required" };
  }
  return { endpoint, p256dh, auth };
}

export function parseSend(raw: unknown): { userId: string | null; message: PushMessage } | { error: string } {
  const body = raw as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return { error: "body must be an object" };
  const userId = body.userId ?? null;
  if (userId !== null && (typeof userId !== "string" || !USER_ID.test(userId))) return { error: "invalid userId" };
  const { title, url, tag, urgency } = body;
  const text = body.body;
  if (typeof title !== "string" || !title.trim() || title.length > 200) return { error: "title is required" };
  if (typeof text !== "string" || !text.trim() || text.length > 1000) return { error: "body is required" };
  if (!isAppPath(url)) return { error: "url must be an app path" };
  if (tag !== undefined && tag !== null && (typeof tag !== "string" || !TAG.test(tag))) return { error: "invalid tag" };
  if (urgency !== undefined && urgency !== "normal" && urgency !== "high") return { error: "invalid urgency" };
  return {
    userId: userId as string | null,
    message: { title, body: text, url, tag: (tag as string | null | undefined) ?? undefined, urgency: urgency ?? "normal" },
  };
}

export const webPushRoutes = new Hono<AppEnv>();

webPushRoutes.get("/api/notifications/web-push/public-key", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  try {
    const { publicKey } = await loadVapid();
    return c.json({ publicKey });
  } catch (err) {
    console.error("GET /api/notifications/web-push/public-key:", err instanceof Error ? err.message : "unknown");
    return c.json({ error: "push keys unavailable" }, 503);
  }
});

webPushRoutes.post("/api/notifications/web-push/subscriptions", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const parsed = parseSubscription(await c.req.json().catch(() => null));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  const userAgent = (c.req.header("user-agent") ?? "").slice(0, 300) || null;
  // Upsert by endpoint: a device re-enabling (or another user signing in on
  // it) moves the one subscription rather than adding a second.
  await prisma.webPushSubscription.upsert({
    where: { endpoint: parsed.endpoint },
    create: { entityId: user, ...parsed, userAgent },
    update: { entityId: user, p256dh: parsed.p256dh, auth: parsed.auth, userAgent },
  });
  return c.json({ ok: true });
});

// Read-only: is this browser's endpoint enabled for the signed-in account?
// Never transfers a device between accounts; only an Enable tap does that.
webPushRoutes.post("/api/notifications/web-push/subscriptions/status", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const endpoint = ((await c.req.json().catch(() => null)) as { endpoint?: unknown } | null)?.endpoint;
  if (typeof endpoint !== "string" || !endpoint) return c.json({ error: "endpoint is required" }, 400);
  const row = await prisma.webPushSubscription.findFirst({ where: { endpoint, entityId: user }, select: { id: true } });
  return c.json({ enabled: !!row });
});

webPushRoutes.delete("/api/notifications/web-push/subscriptions", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const endpoint = ((await c.req.json().catch(() => null)) as { endpoint?: unknown } | null)?.endpoint;
  if (typeof endpoint !== "string" || !endpoint) return c.json({ error: "endpoint is required" }, 400);
  const { count } = await prisma.webPushSubscription.deleteMany({ where: { endpoint, entityId: user } });
  return c.json({ ok: true, removed: count });
});

webPushRoutes.post("/api/notifications/web-push/test", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  try {
    const outcome = await pushToUsers([user], {
      title: "BawtHub", body: "Notifications are on for this device.", url: "/", tag: "bawthub-test",
    });
    return c.json(outcome);
  } catch (err) {
    console.error("POST /api/notifications/web-push/test:", err instanceof Error ? err.message : "unknown");
    return c.json({ error: "push unavailable" }, 503);
  }
});

export const internalWebPushRoutes = new Hono<AppEnv>();

internalWebPushRoutes.post("/internal/web-push/send", async (c) => {
  const parsed = parseSend(await c.req.json().catch(() => null));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  let recipients: string[];
  try {
    recipients = parsed.userId ? [parsed.userId] : await defaultNotificationRecipients();
  } catch (err) {
    console.error("POST /internal/web-push/send: no recipients:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "user directory unavailable" }, 503);
  }
  try {
    return c.json(await pushToUsers(recipients, parsed.message));
  } catch (err) {
    // No push text in logs.
    console.error("POST /internal/web-push/send:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "push unavailable" }, 503);
  }
});
