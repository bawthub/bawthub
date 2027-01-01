/**
 * Push to the devices a user enabled (TASK-2812): browsers over web push, and
 * the iPhone app through Apple (TASK-4005, applePush.ts).
 *
 * The VAPID key pair is generated once and kept in llm-bawt's named-secret
 * store (`web-push/vapid`, create-only), never in source or env. Each device
 * that enables notifications stores one WebPushSubscription row; a push goes
 * to every row of the recipient users, and a subscription the push service
 * reports gone (404/410) is deleted.
 *
 * Logs carry status codes and counts, never the pushed text or an endpoint.
 */
import webpush from "web-push";
import { prisma } from "./prisma";
import { secretStore } from "./auth/secrets";
import { isAppleDevice, readAppleKey, relayApplePush, sendApplePush, type AppleKey, type ApplePush } from "./applePush";

export const VAPID_SECRET_NAME = "web-push/vapid";
/** The push services' contact for this sender. A product URL, not a person. */
const DEFAULT_SUBJECT = "https://bawthub.com";
/** Keep an undelivered push this long for an offline phone. */
const TTL_SECONDS = 24 * 60 * 60;
/** How long a call rings. One delivered later than this shows as a missed call. */
const RING_MS = 45_000;

/** Browser push services (Chrome/Android, Firefox, Safari/iOS, Edge). The server
 *  only ever sends to these, so a stored endpoint can't aim it anywhere else. */
const PUSH_SERVICE_HOSTS = [
  "fcm.googleapis.com",
  "android.googleapis.com",
  "push.services.mozilla.com",
  "push.apple.com",
  "notify.windows.com",
];

export function isPushServiceEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return false;
  // Only the canonical form: web-push re-parses the raw string with Node's
  // legacy parser, which reads canonical URLs the same way (see the test).
  if (url.href !== endpoint) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_SERVICE_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export interface PushMessage {
  title: string;
  body: string;
  /** App path opened on tap. */
  url: string;
  /** Same tag replaces the previous notification from that bot. */
  tag?: string;
  urgency?: "normal" | "high";
  /** App paths of a picture to show and of the sender's own picture (TASK-4260). The
   *  device loads them with the user's sign-in, and shows the text alone when it can't. */
  image?: string;
  icon?: string;
  /** The bot whose chat `url` opens is calling (TASK-4242): a device that can ring does, titled
   *  with the bot's name; every other device shows this as an ordinary message. */
  ring?: boolean;
}

export interface PushOutcome {
  devices: number;
  sent: number;
  /** How many of `sent` were told to ring. */
  rang: number;
  failed: number;
  pruned: number;
}

interface SubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  apnsTopic: string | null;
  appServer: string | null;
  rings: boolean;
  /** Apple's address for calls to this iPhone. */
  ringEndpoint: string | null;
}

export interface WebPushDeps {
  vapid: () => Promise<VapidKeys>;
  list: (userIds: string[]) => Promise<SubscriptionRow[]>;
  remove: (ids: string[]) => Promise<void>;
  markSent: (ids: string[]) => Promise<void>;
  send: (
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: webpush.RequestOptions,
  ) => Promise<unknown>;
  subject: () => string;
  appleKey: () => Promise<AppleKey | null>;
  sendApple: (key: AppleKey, push: ApplePush) => Promise<void>;
  relayApple: (sealKey: string, push: ApplePush) => Promise<void>;
}

export function parseVapid(raw: string): VapidKeys {
  const value = JSON.parse(raw) as Partial<VapidKeys>;
  if (typeof value?.publicKey !== "string" || typeof value?.privateKey !== "string"
    || !value.publicKey || !value.privateKey) {
    throw new Error("stored VAPID pair is malformed");
  }
  return { publicKey: value.publicKey, privateKey: value.privateKey };
}

let vapidPending: Promise<VapidKeys> | null = null;

/** Load (or create once) the VAPID pair; a failure is retried on the next call. */
export function loadVapid(): Promise<VapidKeys> {
  vapidPending ??= secretStore
    .ensureNamed(VAPID_SECRET_NAME, () => {
      const { publicKey, privateKey } = webpush.generateVAPIDKeys();
      return JSON.stringify({ publicKey, privateKey });
    })
    .then(parseVapid)
    .catch((err: unknown) => {
      vapidPending = null;
      throw err;
    });
  return vapidPending;
}

const defaultDeps: WebPushDeps = {
  vapid: loadVapid,
  list: (userIds) => prisma.webPushSubscription.findMany({
    where: { entityId: { in: userIds } },
    select: { id: true, endpoint: true, p256dh: true, auth: true, apnsTopic: true, appServer: true, rings: true, ringEndpoint: true },
  }),
  remove: async (ids) => {
    if (ids.length) await prisma.webPushSubscription.deleteMany({ where: { id: { in: ids } } });
  },
  markSent: async (ids) => {
    if (ids.length) {
      await prisma.webPushSubscription.updateMany({ where: { id: { in: ids } }, data: { lastSentAt: new Date() } });
    }
  },
  send: (subscription, payload, options) => webpush.sendNotification(subscription, payload, options),
  subject: () => DEFAULT_SUBJECT,
  appleKey: readAppleKey,
  sendApple: sendApplePush,
  relayApple: relayApplePush,
};

function statusOf(err: unknown): number | null {
  const code = (err as { statusCode?: unknown } | null)?.statusCode;
  return typeof code === "number" ? code : null;
}

function once<T>(make: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | null = null;
  return () => (made ??= make());
}

/** Whether this user has a device with notifications on, and one that can ring for a call. */
export async function pushReach(userId: string): Promise<{ hasDevice: boolean; canRing: boolean }> {
  const devices = await prisma.webPushSubscription.findMany({ where: { entityId: userId }, select: { rings: true } });
  return { hasDevice: devices.length > 0, canRing: devices.some((device) => device.rings) };
}

/** Push one message to every enabled device of the given users. */
export async function pushToUsers(
  userIds: string[],
  message: PushMessage,
  deps: WebPushDeps = defaultDeps,
): Promise<PushOutcome> {
  const listed = userIds.length ? await deps.list(userIds) : [];
  // Checked again at send time: a row that isn't a push service is dropped.
  const foreign = listed.filter((row) => !isPushServiceEndpoint(row.endpoint)).map((row) => row.id);
  if (foreign.length) await deps.remove(foreign);
  const rows = listed.filter((row) => isPushServiceEndpoint(row.endpoint));
  if (rows.length === 0) return { devices: 0, sent: 0, rang: 0, failed: 0, pruned: foreign.length };
  // Only what these devices need; a missing Apple key must not stop the browsers.
  const web = once(async () => {
    const keys = await deps.vapid();
    const shown = {
      title: message.title, body: message.body, url: message.url, tag: message.tag ?? null,
      image: message.image, icon: message.icon,
    };
    const payload = JSON.stringify(shown);
    const ringing = message.ring ? JSON.stringify({ ...shown, ringUntil: Date.now() + RING_MS }) : payload;
    const options: webpush.RequestOptions = {
      TTL: TTL_SECONDS,
      // A picture arrives like a text message, even on a phone that is asleep.
      urgency: message.urgency === "high" || message.image || message.ring ? "high" : "normal",
      vapidDetails: { subject: deps.subject(), publicKey: keys.publicKey, privateKey: keys.privateKey },
      timeout: 10_000,
    };
    return { payload, ringing, options };
  });
  const appleKey = once(deps.appleKey);
  /** Straight to Apple with this server's own key; without one, through the relay for a phone that agreed to it. */
  const sendApple = async (row: SubscriptionRow, push: ApplePush): Promise<void> => {
    const key = await appleKey();
    if (key) return deps.sendApple(key, push);
    if (!row.auth) throw new Error("no Apple push key");
    return deps.relayApple(row.auth, push);
  };
  /** Whether it rings there. */
  const sendTo = async (row: SubscriptionRow): Promise<boolean> => {
    if (isAppleDevice(row.endpoint)) {
      const { title, body, url, tag, image } = message;
      const push = { endpoint: row.endpoint, topic: row.apnsTopic ?? "", server: row.appServer ?? "", title, body, url, tag, image, ttl: TTL_SECONDS };
      if (message.ring && row.ringEndpoint) {
        try {
          await sendApple(row, { ...push, endpoint: row.ringEndpoint, ringUntil: Date.now() + RING_MS });
          return true;
        } catch (err) {
          // Without Apple's answer it may ring after all, and a call never comes as both.
          if (statusOf(err) === null) throw err;
          console.warn(`[web-push] Apple refused a call: ${statusOf(err)}`);
        }
      }
      await sendApple(row, push);
      return false;
    }
    const { payload, ringing, options } = await web();
    await deps.send({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, row.rings ? ringing : payload, options);
    return !!message.ring && row.rings;
  };
  const sentIds: string[] = [];
  const goneIds: string[] = [];
  let rang = 0;
  let failed = 0;
  await Promise.all(rows.map(async (row) => {
    try {
      if (await sendTo(row)) rang += 1;
      sentIds.push(row.id);
    } catch (err) {
      const status = statusOf(err);
      if (status === 404 || status === 410) {
        goneIds.push(row.id);
      } else {
        failed += 1;
        const reason = (err as { reason?: unknown } | null)?.reason;
        console.warn(`[web-push] send failed: ${status ?? (err instanceof Error ? err.name : "error")}${typeof reason === "string" && reason ? ` ${reason}` : ""}`);
      }
    }
  }));
  await deps.remove(goneIds);
  await deps.markSent(sentIds);
  // A pruned device is gone, not a failure: it no longer counts as a device.
  return {
    devices: rows.length - goneIds.length, sent: sentIds.length, rang, failed, pruned: goneIds.length + foreign.length,
  };
}
