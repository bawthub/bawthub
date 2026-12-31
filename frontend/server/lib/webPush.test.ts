import assert from "node:assert/strict";
import test from "node:test";
import { parse as parseLegacyUrl } from "node:url";
import { isPushServiceEndpoint, parseVapid, pushToUsers, type WebPushDeps } from "./webPush";
import { parseSend, parseSubscription } from "../routes/web-push";
import { isAppPath } from "./pushNotifications";

// TASK-2812: delivery to every enabled device, pruning gone ones.

function rig(statuses: Record<string, number | null>) {
  const sent: Array<{ endpoint: string; payload: string; urgency?: string }> = [];
  const removed: string[] = [];
  const marked: string[] = [];
  const deps: WebPushDeps = {
    vapid: async () => ({ publicKey: "pub", privateKey: "priv" }),
    list: async (users) => Object.keys(statuses)
      .filter(() => users.includes("user-a"))
      .map((id) => ({ id, endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, p256dh: "k", auth: "a", apnsTopic: null, appServer: null, rings: id.startsWith("ringing"), ringEndpoint: null })),
    remove: async (ids) => void removed.push(...ids),
    markSent: async (ids) => void marked.push(...ids),
    send: async (sub, payload, options) => {
      const id = sub.endpoint.split("/").pop()!;
      const status = statuses[id];
      if (status) throw Object.assign(new Error("push failed"), { statusCode: status });
      sent.push({ endpoint: sub.endpoint, payload, urgency: options.urgency });
    },
    subject: () => "https://example.test",
    appleKey: async () => { throw new Error("must not load the Apple key"); },
    sendApple: async () => { throw new Error("no Apple device"); },
    relayApple: async () => { throw new Error("no Apple device"); },
  };
  return { deps, sent, removed, marked };
}

const MESSAGE = { title: "Fixture: Deploy", body: "Done", url: "/chat/fixture", tag: "bawthub-fixture" };

test("no device means nothing sent and no keys needed", async () => {
  const r = rig({});
  r.deps.vapid = async () => { throw new Error("must not load keys"); };
  assert.deepEqual(await pushToUsers(["user-a"], MESSAGE, r.deps), { devices: 0, sent: 0, rang: 0, failed: 0, pruned: 0 });
});

test("every device gets the payload; gone ones are pruned and not counted", async () => {
  const r = rig({ one: null, two: null, gone: 410, missing: 404, broken: 500 });
  const outcome = await pushToUsers(["user-a"], { ...MESSAGE, urgency: "high" }, r.deps);
  assert.deepEqual(outcome, { devices: 3, sent: 2, rang: 0, failed: 1, pruned: 2 });
  assert.deepEqual(r.removed.sort(), ["gone", "missing"]);
  assert.deepEqual(r.marked.sort(), ["one", "two"]);
  assert.deepEqual(JSON.parse(r.sent[0].payload), { title: "Fixture: Deploy", body: "Done", url: "/chat/fixture", tag: "bawthub-fixture" });
  assert.equal(r.sent[0].urgency, "high");
});

test("a picture goes along as app paths and is delivered like a text message", async () => {
  const r = rig({ one: null });
  const picture = { image: "/api/chat/uploads/ma_1/preview", icon: "/api/llm/profiles/bot/fixture/portrait" };
  await pushToUsers(["user-a"], { ...MESSAGE, ...picture }, r.deps);
  assert.deepEqual(JSON.parse(r.sent[0].payload), { ...MESSAGE, ...picture });
  assert.equal(r.sent[0].urgency, "high");
});

test("a call rings the devices that can, and is an ordinary message on the rest", async () => {
  const r = rig({ ringing: null, one: null, "ringing-broken": 500 });
  const before = Date.now();
  const outcome = await pushToUsers(["user-a"], { ...MESSAGE, ring: true }, r.deps);
  assert.deepEqual(outcome, { devices: 3, sent: 2, rang: 1, failed: 1, pruned: 0 });
  const { ringUntil, ...rest } = JSON.parse(r.sent[0].payload);
  assert.deepEqual(rest, MESSAGE);
  assert.ok(ringUntil >= before + 45_000 && ringUntil <= Date.now() + 45_000);
  assert.equal(r.sent[0].urgency, "high");
  assert.deepEqual(JSON.parse(r.sent[1].payload), MESSAGE);
  assert.equal((await pushToUsers(["user-a"], MESSAGE, r.deps)).rang, 0);
  assert.equal(r.sent[2].payload, JSON.stringify(MESSAGE));
  assert.equal((parseSend({ ...MESSAGE, ring: true }) as { message: { ring?: boolean } }).message.ring, true);
  assert.ok("error" in parseSend({ ...MESSAGE, ring: "yes" }));
});

test("a stored endpoint that isn't a push service is dropped, never sent to", async () => {
  const r = rig({ one: null });
  const list = r.deps.list;
  r.deps.list = async (users) => [...await list(users),
    { id: "rogue", endpoint: "https://internal.example.test/hook", p256dh: "k", auth: "a", apnsTopic: null, appServer: null, rings: false, ringEndpoint: null }];
  assert.deepEqual(await pushToUsers(["user-a"], MESSAGE, r.deps), { devices: 1, sent: 1, rang: 0, failed: 0, pruned: 1 });
  assert.deepEqual(r.removed, ["rogue"]);
  assert.equal(r.sent.length, 1);
});

test("other users' devices are not pushed", async () => {
  const r = rig({ one: null });
  assert.equal((await pushToUsers(["user-b"], MESSAGE, r.deps)).devices, 0);
});

test("stored VAPID pair must be complete", () => {
  assert.deepEqual(parseVapid('{"publicKey":"p","privateKey":"s"}'), { publicKey: "p", privateKey: "s" });
  assert.throws(() => parseVapid('{"publicKey":"p"}'));
});

test("subscription bodies need an https endpoint and both keys", () => {
  const good = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "BNcR_abcdefgh", auth: "tBHI_abcdefg" } };
  assert.deepEqual(parseSubscription(good), { endpoint: good.endpoint, p256dh: "BNcR_abcdefgh", auth: "tBHI_abcdefg", apnsTopic: null, appServer: null, rings: false, ringEndpoint: null });
  assert.equal((parseSubscription({ ...good, rings: true }) as { rings: boolean }).rings, true);
  assert.ok("error" in parseSubscription({ ...good, endpoint: "http://fcm.googleapis.com/fcm/send/abc" }));
  for (const endpoint of [
    "https://internal.example.test/hook", "https://fcm.googleapis.com.evil.example/x",
    "https://fcm.googleapis.com:8443/x", "https://user@fcm.googleapis.com/x",
    // Non-canonical forms another URL parser could read differently.
    "https:fcm.googleapis.com/x", "https:/fcm.googleapis.com/x", "https:\\\\fcm.googleapis.com/x",
    "HTTPS://FCM.googleapis.com/x", " https://fcm.googleapis.com/x", "https://fcm.googleapis.com\\@internal.example.test/x",
  ]) assert.ok("error" in parseSubscription({ ...good, endpoint }), endpoint);
  for (const endpoint of [
    "https://web.push.apple.com/QO", "https://updates.push.services.mozilla.com/wpush/v2/x",
    "https://wns2-par02p.notify.windows.com/w/?token=x",
  ]) {
    assert.ok(isPushServiceEndpoint(endpoint), endpoint);
    // web-push sends with the legacy parser; it must target the same host.
    const legacy = parseLegacyUrl(endpoint);
    assert.equal(legacy.hostname, new URL(endpoint).hostname);
    assert.equal(legacy.port, null);
  }
  assert.ok("error" in parseSubscription({ ...good, endpoint: "not a url" }));
  assert.ok("error" in parseSubscription({ endpoint: good.endpoint, keys: { p256dh: "x" } }));
  assert.ok("error" in parseSubscription(null));
});

test("send bodies: app-path links only, optional user", () => {
  const body = { userId: "user-a", botId: "fixture", title: "Fixture", body: "hi", url: "/chat/fixture", tag: "bawthub-fixture", urgency: "high" };
  const parsed = parseSend(body);
  assert.ok(!("error" in parsed));
  assert.equal(parsed.userId, "user-a");
  assert.equal(parsed.message.urgency, "high");
  assert.equal((parseSend({ ...body, userId: null }) as { userId: null }).userId, null);
  for (const url of ["https://evil.example/x", "//evil.example/x", "/a\\b", "chat"]) {
    assert.ok("error" in parseSend({ ...body, url }), url);
    assert.equal(isAppPath(url), false);
    assert.ok("error" in parseSend({ ...body, image: url }), url);
    assert.ok("error" in parseSend({ ...body, icon: url }), url);
  }
  assert.equal((parseSend({ ...body, image: "/api/x" }) as { message: { image?: string } }).message.image, "/api/x");
  assert.ok("error" in parseSend({ ...body, title: " " }));
  assert.ok("error" in parseSend({ ...body, urgency: "loud" }));
});
