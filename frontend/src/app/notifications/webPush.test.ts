import assert from "node:assert/strict";
import test from "node:test";
import { isAppleMobile, keyBytes, pushSupport, type PushEnv } from "./webPush";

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
