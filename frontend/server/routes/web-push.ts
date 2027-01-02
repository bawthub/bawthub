/**
 * Push to a user's devices: browsers (TASK-2812) and the iPhone app (TASK-4005).
 *
 * Public port, signed-in user (under /api/notifications, which the edge
 * router already sends to BawtHub):
 * - GET    /api/notifications/web-push/public-key      the VAPID public key for PushManager.subscribe
 * - POST   /api/notifications/web-push/subscriptions   save this device's subscription (upsert by endpoint)
 * - DELETE /api/notifications/web-push/subscriptions   forget this device ({endpoint})
 * - POST   /api/notifications/web-push/test            push a test notification to the user's devices
 * - GET    /api/notifications/bot-picture?bot=        the bot's avatar as a PNG, for a call or picture text
 * - GET    /api/notifications/apple-push               can this server push to the iPhone app, or which relay could?
 * - PUT    /api/notifications/apple-push               the owner's Apple push key ({keyId, teamId, key}); never sent back
 *
 * Internal port, service-authenticated:
 * - POST /internal/web-push/send         llm-bawt's notify_user channel; returns counts
 * - GET  /internal/web-push/can-ring     ?user=: has this user a device with notifications on, and one that rings for a call?
 *
 * Quiet hours, rate limits and dedupe are llm-bawt's (notify.py); this only delivers.
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { prisma } from "../lib/prisma";
import { boundUser } from "../lib/identity/requestUser";
import { mayUse } from "../middleware/routeGuard";
import { defaultNotificationRecipients } from "../lib/notificationRecipients";
import { isAppleDevice, parseAppleKey, PUSH_RELAY, readAppleKey, STORE_APP, UnusableAppleKey, writeAppleKey } from "../lib/applePush";
import { botPicture, botPicturePath } from "../lib/botPicture";
import { readRoster, seesEveryBot } from "../lib/hiddenBots";
import { llmUnavailable } from "../lib/llmFetch";
import { isAppPath } from "../lib/pushNotifications";
import { isPushServiceEndpoint, loadVapid, pushReach, pushToUsers, type PushMessage } from "../lib/webPush";

const USER_ID = /^[A-Za-z0-9_.@:-]{1,128}$/;
const KEY = /^[A-Za-z0-9_-]{8,256}={0,2}$/;
const TOPIC = /^[A-Za-z0-9.-]{1,155}$/;
/** 32 bytes the phone made for this server. */
const SEAL_KEY = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;
const TAG = /^[A-Za-z0-9_.:-]{1,80}$/;

function isWebOrigin(value: string): boolean {
  return value.length <= 300 && /^https?:/.test(value) && URL.canParse(value) && new URL(value).origin === value;
}

export function parseSubscription(raw: unknown):
  { endpoint: string; p256dh: string; auth: string; apnsTopic: string | null; appServer: string | null; rings: boolean; ringEndpoint: string | null } | { error: string } {
  const body = raw as { endpoint?: unknown; topic?: unknown; server?: unknown; ring?: unknown; sealKey?: unknown; rings?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  const endpoint = body?.endpoint;
  if (typeof endpoint !== "string" || endpoint.length > 2048) return { error: "endpoint is required" };
  if (!isPushServiceEndpoint(endpoint)) return { error: "endpoint must be a browser push service" };
  if (isAppleDevice(endpoint)) {
    const topic = body?.topic;
    if (typeof topic !== "string" || !TOPIC.test(topic)) return { error: "topic is required" };
    const server = body?.server;
    if (typeof server !== "string" || !isWebOrigin(server)) return { error: "server is required" };
    // An app that can't ring sends none.
    const ring = body?.ring ?? null;
    if (ring !== null && (typeof ring !== "string" || !isAppleDevice(ring))) return { error: "ring must be an Apple device address" };
    // Sent only by a person who turned on notifications through the relay.
    const sealKey = body?.sealKey ?? "";
    if (sealKey !== "" && (typeof sealKey !== "string" || !SEAL_KEY.test(sealKey) || topic !== STORE_APP)) return { error: "sealKey is invalid" };
    return { endpoint, p256dh: "", auth: sealKey, apnsTopic: topic, appServer: server, rings: ring !== null, ringEndpoint: ring };
  }
  const p256dh = body?.keys?.p256dh;
  const auth = body?.keys?.auth;
  if (typeof p256dh !== "string" || !KEY.test(p256dh) || typeof auth !== "string" || !KEY.test(auth)) {
    return { error: "keys.p256dh and keys.auth are required" };
  }
  return { endpoint, p256dh, auth, apnsTopic: null, appServer: null, rings: body?.rings === true, ringEndpoint: null };
}

/**
 * The same iPhone's other way in: the app, or the Home Screen web app. The two
 * can't see each other, so turning one on turns the other off and a phone never
 * gets a notification twice. Apple's token doesn't name the phone, so this goes
 * by account: with two iPhones, use the same way on both.
 */
export function replacedOnIphone(userAgent: string | null, endpoint: string): { startsWith: string } | null {
  if (!userAgent?.includes("iPhone")) return null;
  if (isAppleDevice(endpoint)) return { startsWith: "https://web.push.apple.com/" };
  return endpoint.startsWith("https://web.push.apple.com/") ? { startsWith: "https://api." } : null;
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
  const { image, icon, ring } = body;
  if (image !== undefined && !isAppPath(image)) return { error: "image must be an app path" };
  if (icon !== undefined && !isAppPath(icon)) return { error: "icon must be an app path" };
  if (ring !== undefined && typeof ring !== "boolean") return { error: "ring must be true or false" };
  // llm-bawt names the bot's portrait when it has one; most have only an avatar.
  const picture = icon ?? (image || ring ? botPicturePath(body.botId) : undefined);
  return {
    userId: userId as string | null,
    message: { title, body: text, url, tag: (tag as string | null | undefined) ?? undefined, urgency: urgency ?? "normal", image, icon: picture, ring },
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
  const replaced = replacedOnIphone(userAgent, parsed.endpoint);
  await prisma.$transaction([
    prisma.webPushSubscription.upsert({
      where: { endpoint: parsed.endpoint },
      create: { entityId: user, ...parsed, userAgent },
      update: { entityId: user, ...parsed, userAgent },
    }),
    ...(replaced
      ? [prisma.webPushSubscription.deleteMany({
          where: { entityId: user, endpoint: replaced, userAgent: { contains: "iPhone" } },
        })]
      : []),
  ]);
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

webPushRoutes.get("/api/notifications/bot-picture", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const bot = c.req.query("bot") ?? "";
  try {
    // Checked here too: the hiddenBots middleware takes "none" or "all" for a filter, not a bot.
    if (!seesEveryBot(c) && !(await readRoster()).sees(bot)) return c.json({ error: `Bot '${bot}' not found` }, 404);
  } catch (err) {
    return llmUnavailable(c, err);
  }
  const png = await botPicture(bot);
  if (!png) return c.json({ error: "no picture" }, 404);
  return c.body(new Uint8Array(png), 200, { "Content-Type": "image/png", "Cache-Control": "private, no-cache" });
});

webPushRoutes.get("/api/notifications/apple-push",async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const owner = mayUse(c, "PUT", "/api/notifications/apple-push");
  try {
    const key = await readAppleKey();
    // The App Store app says this address before anyone turns it on.
    const relay = key ? {} : { relay: new URL(PUSH_RELAY).host };
    if (!owner) return c.json({ ready: !!key, ...relay });
    return c.json({ ready: !!key, ...relay, owner: true, keyId: key?.keyId ?? null, teamId: key?.teamId ?? null });
  } catch (err) {
    // Its owner has to replace it; that is no reason to offer the relay.
    if (err instanceof UnusableAppleKey) return c.json({ ready: false, broken: true, ...(owner ? { owner, keyId: null, teamId: null } : {}) });
    console.error("GET /api/notifications/apple-push:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "push keys unavailable" }, 503);
  }
});

webPushRoutes.put("/api/notifications/apple-push", async (c) => {
  const key = parseAppleKey(await c.req.json().catch(() => null));
  if (!key) return c.json({ error: "Check the key ID and team ID (10 characters each) and choose the .p8 file Apple gave you" }, 400);
  try {
    await writeAppleKey(key);
    return c.json({ ok: true });
  } catch (err) {
    console.error("PUT /api/notifications/apple-push:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Couldn't save the key" }, 503);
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

internalWebPushRoutes.get("/internal/web-push/can-ring", async (c) => {
  const user = c.req.query("user") ?? "";
  if (!USER_ID.test(user)) return c.json({ error: "invalid user" }, 400);
  return c.json(await pushReach(user));
});
