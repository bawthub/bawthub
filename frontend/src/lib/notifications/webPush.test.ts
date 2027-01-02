import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { resetShellInfoForTests } from "@/lib/nativeShell";
import { useAppStore } from "@/lib/useAppStore";
import {
  devicePush, disablePush, dropDeviceSubscription, enablePush, isAppleMobile, keyBytes, openRingScreenSettings, pushSupport, refreshAppDevice, type PushEnv,
} from "./webPush";

// TASK-2812: which devices can enable push, and the key encoding.

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-S921U) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15";

const env = (over: Partial<PushEnv>): PushEnv => ({
  hasServiceWorker: true, hasPushManager: true, hasNotification: true,
  userAgent: ANDROID, maxTouchPoints: 5, standalone: false, ...over,
});

test("Android Chrome and the iPhone Home Screen app can enable push", () => {
  assert.equal(pushSupport(env({})), "supported");
  assert.equal(pushSupport(env({ userAgent: IPHONE, standalone: true })), "supported");
});

test("iPhone Safari tab is told to add to Home Screen", () => {
  const tab = env({ userAgent: IPHONE, hasPushManager: false, hasNotification: false });
  assert.equal(pushSupport(tab), "needs-home-screen");
  assert.equal(pushSupport({ ...tab, userAgent: MAC, maxTouchPoints: 5 }), "needs-home-screen"); // iPadOS
});

test("other browsers without push are unsupported", () => {
  assert.equal(pushSupport(env({ hasPushManager: false })), "unsupported");
  assert.equal(isAppleMobile({ userAgent: MAC, maxTouchPoints: 0 }), false);
});

test("VAPID key decodes from base64url", () => {
  assert.deepEqual([...keyBytes("AQID_-8")], [1, 2, 3, 255, 239]);
});

// TASK-4005: inside the iPhone app.

/** The app and the server, as this page sees them. */
function iphoneApp(t: TestContext, phone: { permission: string; endpoint?: string; caps?: string[]; ready?: boolean; relay?: string }) {
  const app = { permission: phone.permission, endpoint: phone.endpoint ?? "apple:one", answer: "granted", ring: undefined as string | undefined, sealKey: undefined as string | undefined, calls: [] as string[] };
  /** What each save said about calls. */
  const rings: Array<string | undefined> = [];
  const seals: Array<string | undefined> = [];
  const saved = new Set<string>();
  const server = { down: false };
  const storage = new Map<string, string>();
  const state = () => ({ permission: app.permission, ...(app.permission === "granted" ? { endpoint: app.endpoint, topic: "com.example.app", ring: app.ring, sealKey: app.sealKey } : {}) });
  const globals: Record<string, unknown> = {
    window: { location: { origin: "https://one.example.test" }, Capacitor: {
      addListener: () => ({ remove: () => {} }),
      nativePromise: async (_plugin: string, method: string, options?: { relay?: boolean }) => {
        if (method === "info") return { platform: "ios", capabilities: phone.caps ?? ["push"] };
        app.calls.push(method);
        if (method === "pushEnable" && app.permission === "prompt") app.permission = app.answer;
        if (method === "pushEnable") app.sealKey = options?.relay && app.permission === "granted" ? "seal:one" : undefined;
        if (method === "pushDisable") app.sealKey = undefined;
        return state();
      },
    } },
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (k: string) => storage.delete(k),
    },
    fetch: async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) as { endpoint: string; topic?: string; server?: string; ring?: string; sealKey?: string } : null;
      if (url.endsWith("/apple-push")) return Response.json({ ready: phone.ready ?? true, relay: phone.relay });
      if (server.down) return new Response(null, { status: 503 });
      if (url.endsWith("/status")) return Response.json({ enabled: saved.has(body!.endpoint) });
      if (init?.method === "DELETE") saved.delete(body!.endpoint);
      else {
        assert.equal(body!.topic, "com.example.app");
        assert.equal(body!.server, "https://one.example.test");
        saved.add(body!.endpoint);
        rings.push(body!.ring);
        seals.push(body!.sealKey);
      }
      return Response.json({ ok: true });
    },
  };
  const before = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  resetShellInfoForTests();
  useAppStore.setState({ selectedUser: "user-a" });
  t.after(() => {
    for (const [name, descriptor] of before) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    }
    resetShellInfoForTests();
    useAppStore.setState({ selectedUser: "" });
  });
  return { app, saved, server, rings, seals, phone, storage };
}

test("a server that doesn't answer never reads as off, and turning off can be tried again", async (t) => {
  const { app, saved, server } = iphoneApp(t, { permission: "prompt" });
  await enablePush();
  const on = await devicePush();
  assert.ok(on.state === "on");
  server.down = true;
  await assert.rejects(devicePush());
  await assert.rejects(disablePush(on.subscription));
  assert.equal(app.calls.includes("pushDisable"), false, "the phone stays registered for the retry");
  // An app start meanwhile, with a new Apple address, doesn't lose track of the phone either.
  app.endpoint = "apple:two";
  await assert.rejects(refreshAppDevice());
  server.down = false;
  await refreshAppDevice();
  assert.deepEqual([...saved], ["apple:two"]);
  const again = await devicePush();
  assert.ok(again.state === "on");
  await disablePush(again.subscription);
  assert.deepEqual(await devicePush(), { state: "off" });
  assert.equal(saved.size, 0);
});

test("signing out lets go of the phone even when the server doesn't answer", async (t) => {
  const { app, server } = iphoneApp(t, { permission: "prompt" });
  await enablePush();
  server.down = true;
  await dropDeviceSubscription();
  assert.equal(app.calls.at(-1), "pushDisable");
});

test("the iPhone app turns on, reads as on, and turns off", async (t) => {
  const { app, saved } = iphoneApp(t, { permission: "prompt" });
  assert.deepEqual(await devicePush(), { state: "off" });
  assert.deepEqual(app.calls, ["pushState"], "looking never asks for permission");
  assert.equal(await enablePush(), "enabled");
  const on = await devicePush();
  assert.equal(on.state, "on");
  assert.deepEqual([...saved], ["apple:one"]);
  if (on.state === "on") await disablePush(on.subscription);
  assert.equal(saved.size, 0);
  assert.equal(app.calls.at(-1), "pushDisable");
});

test("the iPhone app says what stands in the way", async (t) => {
  const { app } = iphoneApp(t, { permission: "prompt" });
  app.answer = "denied";
  assert.equal(await enablePush(), "denied");
  assert.deepEqual(await devicePush(), { state: "app-blocked" });
});

test("without an Apple key, or in an app without push, nothing is asked", async (t) => {
  const { app } = iphoneApp(t, { permission: "prompt", ready: false });
  assert.deepEqual(await devicePush(), { state: "app-needs-key", owner: false });
  assert.deepEqual(app.calls, ["pushState"]);
});

// TASK-4766: the App Store app on a server without its own Apple key.
const RELAY = { permission: "prompt", ready: false, relay: "push.example.test", caps: ["push", "pushRelay"] };

test("nothing goes through the relay before the person agrees to it, and turning off ends it", async (t) => {
  const { app, saved, seals } = iphoneApp(t, RELAY);
  assert.deepEqual(await devicePush(), { state: "relay-off", relay: "push.example.test" });
  await refreshAppDevice();
  assert.deepEqual([app.calls, saved.size], [["pushState"], 0], "looking registers nothing");
  assert.equal(await enablePush({ relay: true }), "enabled");
  const on = await devicePush();
  assert.ok(on.state === "on" && on.relay === "push.example.test");
  // Apple gave the phone a new address: the server can still encrypt for it.
  app.endpoint = "apple:two";
  await refreshAppDevice();
  assert.deepEqual([[...saved], seals], [["apple:two"], ["seal:one", "seal:one"]]);
  await disablePush(on.subscription);
  assert.deepEqual([saved.size, app.sealKey], [0, undefined]);
  assert.equal((await devicePush()).state, "relay-off");
});

test("agreeing to the relay when the server can't save it leaves nothing on the phone", async (t) => {
  const { app, server } = iphoneApp(t, RELAY);
  server.down = true;
  await assert.rejects(enablePush({ relay: true }));
  assert.equal(app.sealKey, undefined);
});

test("signing out lets go of a phone whose app closed before it heard that it was saved", async (t) => {
  const { app, saved, storage } = iphoneApp(t, RELAY);
  const answer = globalThis.fetch;
  let atClose = new Map<string, string>();
  globalThis.fetch = async (url, init) => {
    const res = await answer(url, init);
    if (init?.method === "POST" && String(url).endsWith("/subscriptions")) atClose = new Map(storage);
    return res;
  };
  await enablePush({ relay: true });
  // What the phone had when the server saved it is all that the next app start finds.
  storage.clear();
  for (const [key, value] of atClose) storage.set(key, value);
  assert.equal(saved.size, 1);
  await dropDeviceSubscription();
  assert.deepEqual([saved.size, app.sealKey], [0, undefined]);
});

test("a phone the server still has can be turned off when nothing can reach it", async (t) => {
  const { app, saved, phone } = iphoneApp(t, { ...RELAY });
  for (const [state, stop] of [
    ["app-needs-key", () => { phone.relay = undefined; }],
    ["app-blocked", () => { phone.relay = RELAY.relay; app.permission = "denied"; }],
  ] as const) {
    await enablePush({ relay: true });
    stop();
    const now = await devicePush();
    assert.ok(now.state === state && now.subscription);
    await disablePush(now.subscription);
    assert.deepEqual([saved.size, app.sealKey], [0, undefined]);
    const after = await devicePush();
    assert.ok(after.state === state && !after.subscription);
  }
});

test("turning notifications on without that screen never makes a key for the relay", async (t) => {
  const { phone, seals } = iphoneApp(t, { ...RELAY, ready: true });
  await enablePush();
  const on = await devicePush();
  assert.ok(on.state === "on" && !on.relay);
  assert.deepEqual(seals, [undefined]);
  // The server lost its own Apple key: the relay still waits for a yes.
  phone.ready = false;
  assert.equal((await devicePush()).state, "relay-off");
});

test("an app that can't open sealed messages isn't offered the relay", async (t) => {
  iphoneApp(t, { ...RELAY, caps: ["push"] });
  assert.equal((await devicePush()).state, "app-needs-key");
});

test("an app build without push says so", async (t) => {
  iphoneApp(t, { permission: "prompt", caps: ["call"] });
  assert.deepEqual(await devicePush(), { state: "app-unsupported" });
});

test("a changed Apple address is saved again for the account that turned it on, and only then", async (t) => {
  const { app, saved } = iphoneApp(t, { permission: "prompt" });
  await enablePush();
  app.endpoint = "apple:two";
  useAppStore.setState({ selectedUser: "user-b" });
  await refreshAppDevice();
  assert.deepEqual([...saved], ["apple:one"]);
  useAppStore.setState({ selectedUser: "user-a" });
  await refreshAppDevice();
  assert.deepEqual([...saved], ["apple:two"]);
  // Turned off elsewhere (the Home Screen web app took over): stays off.
  saved.clear();
  app.endpoint = "apple:three";
  await refreshAppDevice();
  assert.equal(saved.size, 0);
});

test("an iPhone app that learned to ring, or got a new address for calls, tells the server once", async (t) => {
  const { app, saved, rings } = iphoneApp(t, { permission: "prompt" });
  await enablePush();
  for (const ring of ["calls:one", "calls:two"]) {
    app.ring = ring;
    await refreshAppDevice();
    await refreshAppDevice();
  }
  assert.deepEqual(rings, [undefined, "calls:one", "calls:two"]);
  assert.deepEqual([...saved], ["apple:one"]);
});

test("signing out turns the iPhone app off", async (t) => {
  const { app, saved } = iphoneApp(t, { permission: "prompt" });
  await enablePush();
  await dropDeviceSubscription();
  assert.equal(saved.size, 0);
  assert.equal(app.calls.at(-1), "pushDisable");
});

test("the Android app turns on with web push keys, and is asked nothing about Apple", async (t) => {
  const { app, saved } = iphoneApp(t, { permission: "prompt" });
  const posted: Array<{ url: string; body: string }> = [];
  const keys = { p256dh: "BNcR_abcdefgh", auth: "tBHI_abcdefg" };
  let asked: unknown;
  const capacitor = (globalThis as unknown as { window: { Capacitor: { nativePromise: unknown } } }).window.Capacitor;
  capacitor.nativePromise = async (_plugin: string, method: string, options: unknown) => {
    if (method === "info") return { platform: "android", capabilities };
    if (method === "pushEnable") [asked, app.permission] = [options, "granted"];
    if (method === "ringScreenSettings") return void (ringScreenBlocked = false);
    return app.permission === "granted"
      ? { permission: "granted", endpoint: address, keys, ...(ringScreenBlocked ? { ringScreenBlocked } : {}) }
      : { permission: app.permission };
  };
  let ringScreenBlocked = false;
  let address = "fcm:one";
  let capabilities = ["push"];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    assert.equal(url.endsWith("/apple-push"), false);
    if (url.endsWith("/public-key")) return Response.json({ publicKey: "server-key" });
    const { endpoint } = JSON.parse(String(init?.body)) as { endpoint: string };
    if (url.endsWith("/status")) return Response.json({ enabled: saved.has(endpoint) });
    if (init?.method === "DELETE") saved.delete(endpoint);
    else {
      posted.push({ url, body: String(init?.body) });
      saved.add(endpoint);
    }
    return Response.json({ ok: true });
  }) as typeof fetch;
  assert.deepEqual(await devicePush(), { state: "off" });
  assert.equal(await enablePush(), "enabled");
  assert.deepEqual(asked, { vapid: "server-key" });
  assert.deepEqual(posted.map((p) => JSON.parse(p.body)), [{ endpoint: "fcm:one", keys, rings: false }]);
  assert.equal((await devicePush()).state, "on");
  // The app was updated to one that can ring: the server hears of it once, and the phone stays on.
  capabilities = ["push", "ring"];
  resetShellInfoForTests();
  await refreshAppDevice();
  await refreshAppDevice();
  assert.deepEqual(posted.slice(1).map((p) => JSON.parse(p.body)), [{ endpoint: "fcm:one", keys, rings: true }]);
  assert.deepEqual([...saved], ["fcm:one"]);
  // Android keeps its calls off the lock screen, until the user turns that switch on.
  const blocked = async () => { const now = await devicePush(); return now.state === "on" && now.ringScreenBlocked; };
  assert.equal(await blocked(), undefined);
  ringScreenBlocked = true;
  assert.equal(await blocked(), true);
  await openRingScreenSettings();
  assert.equal(await blocked(), undefined);
  // Google changed the address, and the server already dropped the old one as expired: still on.
  address = "fcm:two";
  saved.clear();
  await refreshAppDevice();
  assert.deepEqual([...saved], ["fcm:two"]);
  // Turned off here: a later address stays off.
  const on = await devicePush();
  assert.ok(on.state === "on");
  await disablePush(on.subscription);
  address = "fcm:three";
  await refreshAppDevice();
  assert.equal(saved.size, 0);
  // Turned off or signed out while a changed address is being saved: that one is off too.
  for (const turnOff of [disablePush, () => dropDeviceSubscription()]) {
    address = "fcm:four";
    await enablePush();
    const shown = await devicePush();
    assert.ok(shown.state === "on");
    address = "fcm:five";
    const saving = refreshAppDevice();
    const off = turnOff(shown.subscription);
    await Promise.all([saving, off]);
    assert.equal(posted.at(-1)?.body.includes("fcm:five"), true);
    assert.equal(saved.size, 0);
    address = "fcm:six";
    await refreshAppDevice();
    assert.equal(saved.size, 0);
  }
});
