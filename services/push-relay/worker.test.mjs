import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import worker, { AppleToken, applePayload, parsePush, phoneKey } from './worker.mjs';

const endpoint = `https://api.push.apple.com/3/device/${'ab'.repeat(32)}`;
const sealed = Buffer.alloc(60, 7).toString('base64');
const good = { endpoint, sealed, ttl: 60 };
const ip = '203.0.113.9';
const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const apple = {
  APPLE_KEY: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), APPLE_KEY_ID: 'ABCDE12345', APPLE_TEAM_ID: 'TEAM123456',
};

function signer(config = {}) {
  const data = new Map();
  const make = () => new AppleToken({ storage: {
    get: async (key) => data.get(key), put: async (key, value) => { data.set(key, value); },
  } }, { ...apple, ...config });
  return { data, make };
}

function harness(over = {}) {
  const counted = [];
  const limit = (name, success = true) => ({ limit: async ({ key }) => { counted.push([name, key]); return { success }; } });
  const object = signer().make();
  const env = {
    SENDER_LIMIT: limit('sender'), PHONE_LIMIT: limit('phone'), RING_LIMIT: limit('ring'),
    APPLE_TOKEN: { idFromName: (name) => name, get: () => object }, ...over,
  };
  const post = (body, { path = '/v1/push', method = 'POST', from = ip } = {}) => worker.fetch(new Request(`https://push.example.test${path}`, {
    method, headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': from },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  }), env);
  return { post, counted, limit };
}

function answering(t, status, body = '') {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, ...init });
    if (status === null) throw new Error('offline');
    return new Response(body, { status });
  });
  return calls;
}

test('a notification goes to Apple for our app, with only the sealed text and a generic line', async (t) => {
  const calls = answering(t, 200);
  const { post, counted } = harness();
  assert.equal((await post(good)).status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, endpoint);
  assert.equal(calls[0].headers['apns-topic'], 'com.bawthub.app');
  assert.equal(calls[0].headers['apns-push-type'], 'alert');
  assert.match(calls[0].headers.authorization, /^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  assert.deepEqual(JSON.parse(calls[0].body), {
    aps: { alert: { title: 'BawtHub', body: 'New message' }, sound: 'default', 'mutable-content': 1 }, sealed,
  });
  assert.deepEqual(counted, [['sender', ip], ['phone', await phoneKey(endpoint)]]);
});

test('a call uses the call address and its own, lower limit', async (t) => {
  const calls = answering(t, 200);
  const { post, counted } = harness();
  assert.equal((await post({ ...good, ring: true })).status, 200);
  assert.equal(calls[0].headers['apns-topic'], 'com.bawthub.app.voip');
  assert.equal(calls[0].headers['apns-push-type'], 'voip');
  assert.deepEqual(JSON.parse(calls[0].body), { aps: {}, sealed });
  assert.equal(counted[1][0], 'ring');
});

test('anything but a sealed message to an Apple device is refused before Apple', async (t) => {
  const calls = answering(t, 200);
  const { post } = harness();
  for (const body of [
    null, {}, { ...good, endpoint: 'https://example.test/3/device/ab' }, { ...good, endpoint: `${endpoint}/../x` },
    { ...good, sealed: 'Hello, this is readable text that should never pass' }, { ...good, sealed: '' },
    { ...good, title: 'Fixture' }, { ...good, ttl: 1e9 }, { ...good, ttl: '60' }, { ...good, ring: 'yes' },
  ]) assert.equal((await post(body)).status, 400, JSON.stringify(body));
  assert.equal((await post({ ...good, sealed: 'A'.repeat(5000) })).status, 400);
  assert.equal((await post(good, { path: '/' })).status, 404);
  assert.equal((await post(good, { method: 'GET' })).status, 404);
  assert.equal(calls.length, 0);
});

test('the largest message it takes fits what Apple takes', () => {
  const largest = parsePush({ ...good, sealed: 'A'.repeat(3840) });
  assert.ok(largest);
  assert.ok(Buffer.byteLength(applePayload(largest)) <= 4096);
  assert.ok(Buffer.byteLength(JSON.stringify({ ...largest, endpoint: endpoint + 'a'.repeat(136) })) <= 5000);
});

test('over a limit it says try later, and Apple is not asked', async (t) => {
  const calls = answering(t, 200);
  const { limit } = harness();
  for (const [name, body] of [['SENDER_LIMIT', good], ['PHONE_LIMIT', good], ['RING_LIMIT', { ...good, ring: true }]]) {
    const answer = await harness({ [name]: limit(name, false) }).post(body);
    assert.equal(answer.status, 429, name);
    assert.equal(answer.headers.get('Retry-After'), '60');
  }
  assert.equal(calls.length, 0);
});

test('a blocked sender or phone is cut off', async (t) => {
  const calls = answering(t, 200);
  const BLOCKED = `2001:db8:0:1::/64, ${await phoneKey(endpoint)}`;
  assert.equal((await harness({ BLOCKED }).post(good)).status, 403);
  const other = { ...good, endpoint: endpoint.replaceAll('ab', 'cd') };
  assert.equal((await harness({ BLOCKED }).post(other, { from: '2001:db8:0:1::7' })).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await harness({ BLOCKED }).post(other)).status, 200);
});

test("a gone phone is passed on; trouble with our own key never looks like the sender's fault", async (t) => {
  for (const [status, reason, expected] of [[410, 'Unregistered', 410], [400, 'BadDeviceToken', 400], [403, 'InvalidProviderToken', 502], [500, 'InternalServerError', 502]]) {
    answering(t, status, JSON.stringify({ reason }));
    const answer = await harness().post(good);
    assert.equal(answer.status, expected);
    assert.equal((await answer.json()).reason, expected === 502 ? undefined : reason);
    t.mock.restoreAll();
  }
  answering(t, null);
  assert.equal((await harness().post(good)).status, 502);
});

test('one token is signed, shared and survives a restart, then renewed; nothing else is stored', async () => {
  const { data, make } = signer();
  const first = make();
  first.clock = () => 1_000_000_000_000;
  const [a, b] = await Promise.all([first.fetch(), first.fetch()].map(async (r) => (await r).json()));
  assert.deepEqual(a, b);
  const [head, claims, signature] = a.value.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'ES256', kid: apple.APPLE_KEY_ID });
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url')), { iss: apple.APPLE_TEAM_ID, iat: 1_000_000_000 });
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`),
    { key: createPublicKey(pair.publicKey.export({ type: 'spki', format: 'pem' })), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
  const again = make();
  again.clock = () => 1_000_000_000_000 + 39 * 60_000;
  assert.equal((await (await again.fetch()).json()).value, a.value);
  again.clock = () => 1_000_000_000_000 + 41 * 60_000;
  assert.notEqual((await (await again.fetch()).json()).value, a.value);
  assert.deepEqual([...data.keys()], ['token']);
  assert.equal((await signer({ APPLE_KEY: undefined }).make().fetch()).status, 503);
});

test('the promise not to log holds in the code and the config', () => {
  const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
  assert.match(read('./wrangler.toml'), /\[observability\]\nenabled = false/);
  assert.doesNotMatch(read('./worker.mjs') + read('../shared/http.mjs'), /console\./);
});
