/**
 * Push to the iPhone app through Apple's push service (TASK-4005).
 *
 * The app's devices are WebPushSubscription rows like any other, so quiet
 * hours, limits, dedupe and pruning are shared (webPush.ts). Their endpoint is
 * Apple's address for the device token, and `apnsTopic` the app's bundle ID.
 *
 * Apple only takes pushes signed with a key from the developer account that
 * signed the app. The owner enters it in Settings › Phone app; it is kept in
 * the secret store and never sent back.
 *
 * A server without that key reaches the App Store app through BawtHub's relay
 * (TASK-4766, services/push-relay), once the person turned that on in the app.
 * It only ever gets the message encrypted, with a key that phone made for this
 * server.
 */
import { createCipheriv, createPrivateKey, randomBytes, sign } from "node:crypto";
import { connect, constants } from "node:http2";
import { secretStore } from "./auth/secrets";

export const APPLE_KEY_SECRET = "apple-push";
const DEVICE = /^https:\/\/api\.(?:sandbox\.)?push\.apple\.com\/3\/device\/[0-9a-f]{64,200}$/;
const ID = /^[A-Z0-9]{10}$/;
/** Apple refuses a larger payload. */
const MAX_PAYLOAD = 4096;
/** The relay takes 3840 base64 characters: the nonce, the text and the tag. */
const MAX_SEALED_TEXT = 3840 / 4 * 3 - 12 - 16;
/** The app says this address before anyone turns it on. */
export const PUSH_RELAY = "https://push.bawthub.com/v1/push";
/** The only app the relay sends to. */
export const STORE_APP = "com.bawthub.app";
const TIMEOUT_MS = 10_000;
/** Apple wants a token reused for 20 to 60 minutes. */
const TOKEN_MS = 40 * 60_000;

export interface AppleKey {
  keyId: string;
  teamId: string;
  /** The .p8 file's text. */
  key: string;
}

export interface ApplePush {
  endpoint: string;
  topic: string;
  /** The web origin the app knows this server by; a tap opens `url` there. */
  server: string;
  title: string;
  body: string;
  url: string;
  tag?: string;
  /** App path of a picture. Today's app shows the text; one that can load it finds it here. */
  image?: string;
  /** Seconds Apple keeps it for a phone that is off. */
  ttl: number;
  /** A call (TASK-4736): `endpoint` is the phone's address for calls, and it rings until this time (epoch ms). */
  ringUntil?: number;
}

/** A device of the iPhone app, not a browser. */
export function isAppleDevice(endpoint: string): boolean {
  return DEVICE.test(endpoint);
}

export function parseAppleKey(raw: unknown): AppleKey | null {
  const value = raw as Partial<Record<keyof AppleKey, unknown>> | null;
  const text = (field: unknown) => (typeof field === "string" ? field.trim() : "");
  const [keyId, teamId, key] = [text(value?.keyId), text(value?.teamId), text(value?.key)];
  if (!ID.test(keyId) || !ID.test(teamId) || key.length > 4096) return null;
  try {
    const parsed = createPrivateKey(key);
    if (parsed.asymmetricKeyType !== "ec" || parsed.asymmetricKeyDetails?.namedCurve !== "prime256v1") return null;
  } catch {
    return null;
  }
  return { keyId, teamId, key };
}

export class UnusableAppleKey extends Error {}

/** Null only when the owner hasn't added one: a stored key that can't be used throws, so it never looks like
 *  a server that needs the relay. */
export async function readAppleKey(): Promise<AppleKey | null> {
  const raw = await secretStore.readService(APPLE_KEY_SECRET);
  if (raw === null) return null;
  let key: AppleKey | null = null;
  try {
    key = parseAppleKey(JSON.parse(raw));
  } catch {
    // Not JSON: as unusable as any other wrong key.
  }
  if (!key) throw new UnusableAppleKey("the stored Apple push key can't be used");
  return key;
}

export async function writeAppleKey(key: AppleKey): Promise<void> {
  await secretStore.writeService(APPLE_KEY_SECRET, JSON.stringify(key));
}

let token: { for: string; at: number; value: string } | null = null;

export function appleToken(key: AppleKey, now = Date.now()): string {
  const owner = `${key.teamId}/${key.keyId}/${key.key}`;
  if (token?.for === owner && now - token.at < TOKEN_MS) return token.value;
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const head = `${part({ alg: "ES256", kid: key.keyId })}.${part({ iss: key.teamId, iat: Math.floor(now / 1000) })}`;
  const signature = sign("sha256", Buffer.from(head), { key: createPrivateKey(key.key), dsaEncoding: "ieee-p1363" });
  token = { for: owner, at: now, value: `${head}.${signature.toString("base64url")}` };
  return token.value;
}

export function applePayload(push: Pick<ApplePush, "title" | "body" | "url" | "server" | "tag" | "image">): string {
  const build = (body: string) => JSON.stringify({
    aps: {
      alert: { title: push.title, body }, sound: "default",
      ...(push.tag ? { "thread-id": push.tag } : {}),
      // Lets the app add the picture before the notification shows.
      ...(push.image ? { "mutable-content": 1 } : {}),
    },
    url: push.url,
    server: push.server,
    image: push.image,
  });
  return fit(build, push.body, MAX_PAYLOAD);
}

/** Shortens `body` until what `build` makes of it fits. */
function fit(build: (body: string) => string, text: string, max: number): string {
  let body = text;
  let payload = build(body);
  while (Buffer.byteLength(payload) > max && body) {
    // Whole characters, so an emoji is never cut in half.
    body = Array.from(body).slice(0, -20).join("");
    payload = build(body && `${body}…`);
  }
  return payload;
}

/** The app shows it as an incoming call from `title`; one that arrives after `ringUntil` was missed. */
export const appleRingPayload = ({ title, url, server, ringUntil }: Pick<ApplePush, "title" | "url" | "server" | "ringUntil">): string =>
  JSON.stringify({ aps: {}, title, url, server, ringUntil });

/** Resolves once Apple took it. Rejects with `statusCode`; 410 means the device is gone. */
export function sendApplePush(key: AppleKey, push: ApplePush): Promise<void> {
  const url = new URL(push.endpoint);
  const rings = push.ringUntil !== undefined;
  return new Promise((resolve, reject) => {
    const session = connect(url.origin);
    const finish = (err?: Error) => {
      clearTimeout(timer);
      session.destroy();
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(() => finish(new Error("Apple push timed out")), TIMEOUT_MS);
    session.on("error", finish);
    const request = session.request({
      [constants.HTTP2_HEADER_METHOD]: "POST",
      [constants.HTTP2_HEADER_PATH]: url.pathname,
      authorization: `bearer ${appleToken(key)}`,
      "apns-topic": rings ? `${push.topic}.voip` : push.topic,
      "apns-push-type": rings ? "voip" : "alert",
      "apns-priority": "10",
      "apns-expiration": String(Math.floor(Date.now() / 1000) + push.ttl),
      // A newer one from the same bot replaces it, as on the web. Apple's limit is 64 bytes.
      ...(!rings && push.tag && push.tag.length <= 64 ? { "apns-collapse-id": push.tag } : {}),
    });
    let status = 0;
    let answer = "";
    request.setEncoding("utf8");
    request.on("response", (headers) => { status = Number(headers[constants.HTTP2_HEADER_STATUS]); });
    request.on("data", (chunk: string) => { answer += chunk; });
    request.on("error", finish);
    request.on("end", () => {
      if (status === 200) return finish();
      let reason = "";
      try {
        reason = String((JSON.parse(answer) as { reason?: unknown }).reason ?? "");
      } catch {
        // The status says enough.
      }
      // A token Apple doesn't know is as gone as one it retired.
      finish(Object.assign(new Error(reason || "Apple push failed"), { statusCode: reason === "BadDeviceToken" ? 410 : status, reason }));
    });
    request.end(rings ? appleRingPayload(push) : applePayload(push));
  });
}

/** What the phone opens with `sealKey`: AES-256-GCM, as Apple's CryptoKit reads it (nonce, text, tag). */
export function sealApplePush(sealKey: string, push: ApplePush): string {
  const { title, url, server, tag, ringUntil } = push;
  const text = ringUntil !== undefined
    ? appleRingPayload(push)
    : fit((body) => JSON.stringify({ title, body, url, server, tag }), push.body, MAX_SEALED_TEXT);
  if (Buffer.byteLength(text) > MAX_SEALED_TEXT) throw new Error("push is too long to seal");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(sealKey, "base64"), nonce);
  return Buffer.concat([nonce, cipher.update(text, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64");
}

/** As sendApplePush, for a server without its own Apple key. */
export async function relayApplePush(sealKey: string, push: ApplePush): Promise<void> {
  const answer = await fetch(PUSH_RELAY, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      endpoint: push.endpoint, sealed: sealApplePush(sealKey, push), ttl: push.ttl, ring: push.ringUntil !== undefined,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (answer.ok) return;
  const said = (await answer.json().catch(() => null)) as { reason?: unknown; error?: unknown } | null;
  const reason = String(said?.reason || said?.error || "");
  // Apple may still have taken it, so this counts as no answer.
  if (reason === "apple_unreachable") throw new Error(reason);
  // Only Apple's word retires a phone, never the relay's own 404.
  const gone = answer.status === 410 || reason === "BadDeviceToken";
  throw Object.assign(new Error(reason || "Push relay failed"), { statusCode: gone ? 410 : answer.status === 404 ? 502 : answer.status, reason });
}
