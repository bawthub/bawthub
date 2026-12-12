import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { acquirePlayback, resetPlaybackLockForTests } from "./playbackLock";
import { resetShellInfoForTests } from "./nativeShell";

/** A phone app whose lock refuses everything, as it does while a call holds it. */
function callHoldingLock(t: TestContext) {
  const asked: unknown[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      Capacitor: {
        isNativePlatform: () => true,
        isPluginAvailable: () => true,
        nativePromise: async (_plugin: string, method: string, options: unknown) => {
          if (method === "info") {
            return { shellApi: 1, appVersion: "1.0.33", platform: "android", capabilities: ["playbackLock"], callSupported: true };
          }
          if (method === "playbackAcquire") {
            asked.push(options);
            return { granted: false };
          }
          return {};
        },
        addListener: () => ({ remove: () => {} }),
      },
    },
  });
  resetShellInfoForTests();
  resetPlaybackLockForTests();
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else delete (globalThis as { window?: unknown }).window;
    resetShellInfoForTests();
    resetPlaybackLockForTests();
  });
  return asked;
}

test("outside a call, the phone app's lock decides", async (t) => {
  const asked = callHoldingLock(t);
  assert.equal(await acquirePlayback("turn-1"), false);
  assert.deepEqual(asked, [{ turnId: "turn-1" }]);
});

test("in a call, another bot's reply plays without asking the call's lock", async (t) => {
  // TASK-3101: the call held the lock, so a reply to Al's delivery was refused and never spoken.
  const asked = callHoldingLock(t);
  assert.equal(await acquirePlayback("turn-2", { inCall: true }), true);
  assert.deepEqual(asked, []);
});
