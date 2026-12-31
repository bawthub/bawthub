/**
 * Passes notifications and calls from people's own BawtHub servers to the
 * iPhone app (TASK-4766). Apple only takes them signed with the app
 * publisher's key, which can't be handed out.
 *
 * It keeps no message, phone or sender, and writes no logs. A message arrives
 * encrypted with a key only that server and that phone have. What the relay
 * does see is listed in README.md, and the app says the same: change neither
 * without the other.
 */
import { clientNetwork, readJson, reply } from '../shared/http.mjs';

const APP = 'com.bawthub.app';
const DEVICE = /^https:\/\/api\.(?:sandbox\.)?push\.apple\.com\/3\/device\/[0-9a-f]{64,200}$/;
// AES-GCM's nonce, text and tag, in base64. Apple takes 4096 bytes with our wrapping.
const SEALED = /^[A-Za-z0-9+/]{40,3840}={0,2}$/;
const DAY = 24 * 60 * 60;
// Apple wants one token reused for 20 to 60 minutes.
const TOKEN_MS = 40 * 60_000;
// Apple's answers about this phone or message. Any other refusal is about our key.
const FOR_SENDER = new Set([400, 410, 413, 429]);

export default {
  async fetch(request, env) {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/v1/push') return reply(404, { error: 'not_found' });
    const sender = clientNetwork(request.headers.get('CF-Connecting-IP'));
    if (!sender || !env.SENDER_LIMIT || !env.PHONE_LIMIT || !env.RING_LIMIT || !env.APPLE_TOKEN) {
      return reply(503, { error: 'service_unavailable' });
    }
    const blocked = new Set((env.BLOCKED ?? '').split(/[\s,]+/).filter(Boolean));
    if (blocked.has(sender)) return reply(403, { error: 'blocked' });
    if (!(await env.SENDER_LIMIT.limit({ key: sender })).success) return slowDown();

    const push = parsePush(await readJson(request, 5000));
    if (!push) return reply(400, { error: 'invalid_request' });
    const phone = await phoneKey(push.endpoint);
    if (blocked.has(phone)) return reply(403, { error: 'blocked' });
    if (!(await (push.ring ? env.RING_LIMIT : env.PHONE_LIMIT).limit({ key: phone })).success) return slowDown();

    try {
      return await toApple(push, await appleToken(env));
    } catch {
      return reply(502, { error: 'apple_unreachable' });
    }
  },
};

const slowDown = () => reply(429, { error: 'try_later' }, { 'Retry-After': '60' });

/** Exactly these fields, so nothing readable can come along by mistake. */
export function parsePush(body) {
  if (!body || Object.keys(body).some((key) => !['endpoint', 'sealed', 'ring', 'ttl'].includes(key))) return null;
  const { endpoint, sealed, ring = false, ttl } = body;
  if (typeof endpoint !== 'string' || !DEVICE.test(endpoint)) return null;
  if (typeof sealed !== 'string' || !SEALED.test(sealed)) return null;
  if (typeof ring !== 'boolean' || !Number.isInteger(ttl) || ttl < 0 || ttl > DAY) return null;
  return { endpoint, sealed, ring, ttl };
}

/** How a phone is named in the limits and in BLOCKED. */
export async function phoneKey(endpoint) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint.split('/').at(-1)));
  return Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('');
}

/** The phone puts the real text in; if it can't read `sealed`, this is what shows. */
export const applePayload = ({ sealed, ring }) => JSON.stringify(ring
  ? { aps: {}, sealed }
  : { aps: { alert: { title: 'BawtHub', body: 'New message' }, sound: 'default', 'mutable-content': 1 }, sealed });

async function toApple(push, token) {
  const answer = await fetch(push.endpoint, {
    method: 'POST',
    headers: {
      authorization: `bearer ${token}`,
      'apns-topic': push.ring ? `${APP}.voip` : APP,
      'apns-push-type': push.ring ? 'voip' : 'alert',
      'apns-priority': '10',
      'apns-expiration': String(Math.floor(Date.now() / 1000) + push.ttl),
    },
    body: applePayload(push),
    signal: AbortSignal.timeout(8000),
  });
  if (answer.status === 200) return reply(200, { ok: true });
  const reason = (await answer.json().catch(() => null))?.reason;
  if (!FOR_SENDER.has(answer.status)) return reply(502, { error: 'apple_refused' });
  return reply(answer.status, { error: 'apple_refused', reason: typeof reason === 'string' ? reason : '' });
}

let cached = null;

async function appleToken(env) {
  if (cached && Date.now() - cached.at < TOKEN_MS) return cached.value;
  const answer = await env.APPLE_TOKEN.get(env.APPLE_TOKEN.idFromName('v1')).fetch('https://token/');
  if (!answer.ok) throw new Error('no token');
  cached = await answer.json();
  return cached.value;
}

/** One place signs, because Apple refuses a sender that keeps making new tokens. It stores that token only. */
export class AppleToken {
  constructor(state, env) {
    this.storage = state.storage;
    this.env = env;
    this.clock = Date.now;
    this.pending = null;
  }

  async fetch() {
    try {
      this.pending ??= this.current().finally(() => { this.pending = null; });
      return Response.json(await this.pending);
    } catch {
      return reply(503, { error: 'service_unavailable' });
    }
  }

  async current() {
    const { APPLE_KEY, APPLE_KEY_ID, APPLE_TEAM_ID } = this.env;
    const now = this.clock();
    const stored = await this.storage.get('token');
    if (stored?.keyId === APPLE_KEY_ID && now - stored.at < TOKEN_MS) return { value: stored.value, at: stored.at };
    const value = await signToken(APPLE_KEY, APPLE_KEY_ID, APPLE_TEAM_ID, now);
    await this.storage.put('token', { value, at: now, keyId: APPLE_KEY_ID });
    return { value, at: now };
  }
}

export async function signToken(pem, keyId, teamId, now) {
  const der = Uint8Array.from(atob(pem.replace(/-----[A-Z ]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const part = (value) => base64url(new TextEncoder().encode(JSON.stringify(value)));
  const head = `${part({ alg: 'ES256', kid: keyId })}.${part({ iss: teamId, iat: Math.floor(now / 1000) })}`;
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(head));
  return `${head}.${base64url(new Uint8Array(signature))}`;
}
