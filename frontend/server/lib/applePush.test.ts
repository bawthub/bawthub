import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { createServer } from "node:http2";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { applePayload, appleToken, isAppleDevice, parseAppleKey, sendApplePush, type AppleKey } from "./applePush";
import { pushToUsers, type WebPushDeps } from "./webPush";
import { parseSubscription, replacedOnIphone } from "../routes/web-push";

// TASK-4005: notifications to the iPhone app.

const pem = (curve: string) => generateKeyPairSync("ec", { namedCurve: curve }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const KEY: AppleKey = { keyId: "ABCDE12345", teamId: "TEAM123456", key: pem("prime256v1") };
const DEVICE = `https://api.push.apple.com/3/device/${"ab".repeat(32)}`;
const SANDBOX = DEVICE.replace("api.", "api.sandbox.");
const CALLS = DEVICE.replaceAll("ab", "cd");
const WEB = "https://web.push.apple.com/QO";
const SERVER = "https://one.example.test";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)";

test("only a whole P-256 key with Apple's IDs is accepted", () => {
  assert.equal(parseAppleKey(KEY)?.keyId, KEY.keyId);
  assert.equal(parseAppleKey({ ...KEY, keyId: "short" }), null);
  assert.equal(parseAppleKey({ ...KEY, key: "-----BEGIN " + "PRIVATE KEY-----" }), null);
  assert.equal(parseAppleKey({ ...KEY, key: pem("secp384r1") }), null);
  assert.equal(parseAppleKey(null), null);
});

test("the token is signed for the team, reused, then renewed", () => {
  const at = Date.UTC(2026, 0, 1);
  const token = appleToken(KEY, at);
  const [head, claims, signature] = token.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(head, "base64url").toString()), { alg: "ES256", kid: KEY.keyId });
  assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url").toString()), { iss: KEY.teamId, iat: at / 1000 });
  assert.ok(verify("sha256", Buffer.from(`${head}.${claims}`),
    { key: createPublicKey(KEY.key), dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
  assert.equal(appleToken(KEY, at + 39 * 60_000), token);
  assert.notEqual(appleToken(KEY, at + 41 * 60_000), token);
  assert.notEqual(appleToken({ ...KEY, keyId: "OTHER12345" }, at), token);
});

test("a long message is shortened to Apple's limit without cutting an emoji", () => {
  const payload = applePayload({ title: "Fixture", body: "🙂".repeat(1000), url: "/chat/fixture", server: SERVER, tag: "bawthub-fixture" });
  assert.ok(Buffer.byteLength(payload) <= 4096);
  const { aps, url, server } = JSON.parse(payload);
  assert.match(aps.alert.body, /^(🙂)+…$/u);
  assert.equal(aps["thread-id"], "bawthub-fixture");
  assert.equal(url, "/chat/fixture");
  assert.equal(server, SERVER, "a tap must open the server that sent it");
});

test("a picture's path is there for the app to load, and only then may it change the notification", () => {
  const push = { title: "Fixture", body: "hi", url: "/chat/fixture", server: SERVER };
  const withPicture = JSON.parse(applePayload({ ...push, image: "/api/chat/uploads/ma_1/preview" }));
  assert.equal(withPicture.image, "/api/chat/uploads/ma_1/preview");
  assert.equal(withPicture.aps["mutable-content"], 1);
  assert.equal("mutable-content" in JSON.parse(applePayload(push)).aps, false);
});

test("a device is the app's only on Apple's own address, and needs the app's ID", () => {
  assert.ok(isAppleDevice(DEVICE));
  assert.ok(isAppleDevice(SANDBOX));
  assert.equal(isAppleDevice(WEB), false);
  assert.equal(isAppleDevice(`${DEVICE}/../x`), false);
  assert.deepEqual(parseSubscription({ endpoint: DEVICE, topic: "com.example.app", server: SERVER }),
    { endpoint: DEVICE, p256dh: "", auth: "", apnsTopic: "com.example.app", appServer: SERVER, rings: false, ringEndpoint: null });
  for (const server of [undefined, "", `${SERVER}/`, `${SERVER}/chat`, "one.example.test", "capacitor://localhost"]) {
    assert.ok("error" in parseSubscription({ endpoint: DEVICE, topic: "com.example.app", server }), String(server));
  }
  assert.ok("error" in parseSubscription({ endpoint: DEVICE, server: SERVER }));
  const ringing = parseSubscription({ endpoint: DEVICE, topic: "com.example.app", server: SERVER, ring: CALLS });
  assert.ok(!("error" in ringing) && ringing.rings && ringing.ringEndpoint === CALLS);
  for (const ring of [WEB, true, ""]) {
    assert.ok("error" in parseSubscription({ endpoint: DEVICE, topic: "com.example.app", server: SERVER, ring }), String(ring));
  }
  assert.ok("error" in parseSubscription({ endpoint: DEVICE, topic: "a\r\nb", server: SERVER }));
});

test("on an iPhone the app and the Home Screen web app replace each other; nothing else is touched", () => {
  assert.deepEqual(replacedOnIphone(IPHONE, DEVICE), { startsWith: "https://web.push.apple.com/" });
  const app = replacedOnIphone(IPHONE, WEB);
  assert.ok(app && DEVICE.startsWith(app.startsWith) && SANDBOX.startsWith(app.startsWith) && !WEB.startsWith(app.startsWith));
  assert.equal(replacedOnIphone("Mozilla/5.0 (Macintosh)", WEB), null);
  assert.equal(replacedOnIphone(null, DEVICE), null);
  assert.equal(replacedOnIphone(IPHONE, "https://fcm.googleapis.com/x"), null);
});

function deps(over: Partial<WebPushDeps>) {
  const sent: string[] = [];
  const removed: string[] = [];
  const all: WebPushDeps = {
    vapid: async () => ({ publicKey: "pub", privateKey: "priv" }),
    list: async () => [
      { id: "app", endpoint: DEVICE, p256dh: "", auth: "", apnsTopic: "com.example.app", appServer: SERVER, rings: false, ringEndpoint: null },
      { id: "web", endpoint: "https://fcm.googleapis.com/x", p256dh: "k", auth: "a", apnsTopic: null, appServer: null, rings: false, ringEndpoint: null },
    ],
    remove: async (ids) => void removed.push(...ids),
    markSent: async () => {},
    send: async () => void sent.push("web"),
    subject: () => "https://example.test",
    appleKey: async () => KEY,
    sendApple: async (_key, push) => void sent.push(`app ${push.topic} ${push.server}${push.url}`),
    ...over,
  };
  return { all, sent, removed };
}
const MESSAGE = { title: "Fixture", body: "Done", url: "/chat/fixture" };

test("one message reaches the app and the browsers", async () => {
  const d = deps({});
  assert.deepEqual(await pushToUsers(["user-a"], MESSAGE, d.all), { devices: 2, sent: 2, rang: 0, failed: 0, pruned: 0 });
  assert.deepEqual(d.sent.sort(), [`app com.example.app ${SERVER}/chat/fixture`, "web"]);
});

test("a call rings an iPhone that can, and never comes with an ordinary notification too", async () => {
  const call = { ...MESSAGE, ring: true };
  const row = { id: "app", endpoint: DEVICE, p256dh: "", auth: "", apnsTopic: "com.example.app", appServer: SERVER, rings: true, ringEndpoint: CALLS };
  const pushed = async (refuse: Error | null, message = call) => {
    const to: string[] = [];
    const outcome = await pushToUsers(["user-a"], message, deps({
      list: async () => [row],
      sendApple: async (_key, push) => {
        to.push(push.endpoint);
        assert.equal(push.ringUntil !== undefined, push.endpoint === CALLS);
        if (refuse && push.endpoint === CALLS) throw refuse;
      },
    }).all);
    return { to, sent: outcome.sent, rang: outcome.rang, pruned: outcome.pruned };
  };
  assert.deepEqual(await pushed(null), { to: [CALLS], sent: 1, rang: 1, pruned: 0 });
  assert.deepEqual(await pushed(null, { ...MESSAGE, ring: false }), { to: [DEVICE], sent: 1, rang: 0, pruned: 0 });
  // Apple refused the call: it comes as a notification, and the phone stays on.
  assert.deepEqual(await pushed(Object.assign(new Error("x"), { statusCode: 410 })), { to: [CALLS, DEVICE], sent: 1, rang: 0, pruned: 0 });
  // No answer: it may have rung.
  assert.deepEqual(await pushed(new Error("Apple push timed out")), { to: [CALLS], sent: 0, rang: 0, pruned: 0 });
});

test("without an Apple key the browsers still get it and the phone stays on", async () => {
  const d = deps({ appleKey: async () => null });
  assert.deepEqual(await pushToUsers(["user-a"], MESSAGE, d.all), { devices: 2, sent: 1, rang: 0, failed: 1, pruned: 0 });
  assert.deepEqual(d.removed, []);
});

test("Apple's answer decides: taken, device gone, or a failure with its reason", async (t) => {
  const seen: Array<Record<string, unknown>> = [];
  const answers = [[200, ""], [200, ""], [410, '{"reason":"Unregistered"}'], [400, '{"reason":"BadDeviceToken"}'], [403, '{"reason":"InvalidProviderToken"}']] as const;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const [status, text] = answers[seen.length];
      seen.push({ ...req.headers, body: JSON.parse(body) });
      res.writeHead(status);
      res.end(text);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const push = {
    ...MESSAGE, tag: "bawthub-fixture", topic: "com.example.app", server: SERVER, ttl: 60,
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/3/device/abc`,
  };
  await sendApplePush(KEY, push);
  assert.equal(seen[0][":path"], "/3/device/abc");
  assert.equal(seen[0]["apns-topic"], "com.example.app");
  assert.equal(seen[0]["apns-collapse-id"], "bawthub-fixture");
  assert.match(String(seen[0].authorization), /^bearer /);
  assert.equal(seen[0]["apns-push-type"], "alert");
  await sendApplePush(KEY, { ...push, ringUntil: 5 });
  assert.equal(seen[1]["apns-topic"], "com.example.app.voip");
  assert.equal(seen[1]["apns-push-type"], "voip");
  assert.equal(seen[1]["apns-collapse-id"], undefined);
  assert.deepEqual(seen[1].body, { aps: {}, title: MESSAGE.title, url: MESSAGE.url, server: SERVER, ringUntil: 5 });
  await assert.rejects(sendApplePush(KEY, push), { statusCode: 410 });
  await assert.rejects(sendApplePush(KEY, push), { statusCode: 410 });
  await assert.rejects(sendApplePush(KEY, push), { statusCode: 403, reason: "InvalidProviderToken" });
});
