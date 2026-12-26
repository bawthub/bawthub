import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { acquirePlayback, currentPlaybackOwner, onPlaybackRevoked, releasePlayback, resetPlaybackLockForTests } from "./playbackLock";
import { resetShellInfoForTests } from "@/lib/nativeShell";

/** A phone app whose lock refuses everything, as it does while a call holds it. */
function callHoldingLock(t: TestContext, grant = false) {
  const asked: unknown[] = [];
  const released: unknown[] = [];
  const revoke: { fire: (() => void) | null } = { fire: null };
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
            return { granted: grant };
          }
          if (method === "playbackRelease") released.push(true);
          return {};
        },
        addListener: (_p: string, event: string, cb: () => void) => {
          if (event === "playbackRevoked") revoke.fire = cb;
          return { remove: () => { revoke.fire = null; } };
        },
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
  return { asked, released, revoke };
}

test("outside a call, the phone app's lock decides", async (t) => {
  const { asked } = callHoldingLock(t);
  assert.equal(await acquirePlayback("turn-1"), null);
  assert.deepEqual(asked, [{ turnId: "turn-1" }]);
});

test("in a call, another bot's reply plays without asking the call's lock", async (t) => {
  // TASK-3101: the call held the lock, so a reply to Al's delivery was refused and never spoken.
  const { asked } = callHoldingLock(t);
  assert.notEqual(await acquirePlayback("turn-2", { inCall: true }), null);
  assert.deepEqual(asked, []);
});

// TASK-3492: grants are fenced by token.
test("an older grant never displaces a newer one", async (t) => {
  const lock = callHoldingLock(t, true);
  const older = acquirePlayback("a");
  const newer = await acquirePlayback("b");
  const late = await older;
  releasePlayback(late);
  assert.equal(currentPlaybackOwner(), newer);
  assert.equal(lock.released.length, 0, "a superseded token releases nothing");
  releasePlayback(newer);
  assert.equal(lock.released.length, 1);
});

test("a stale cleanup leaves a newer grant alone", async (t) => {
  const lock = callHoldingLock(t, true);
  const first = await acquirePlayback("a");
  const second = await acquirePlayback("b");
  releasePlayback(first);
  assert.equal(currentPlaybackOwner(), second);
  assert.equal(lock.released.length, 0);
  releasePlayback(second);
  assert.equal(lock.released.length, 1);
});

test("a grant pending during Clear is handed back when it lands", async (t) => {
  const lock = callHoldingLock(t, true);
  let cleared = false;
  const pending = acquirePlayback("a").then((token) => { if (cleared) releasePlayback(token); return token; });
  cleared = true;
  await pending;
  assert.equal(currentPlaybackOwner(), null);
  assert.equal(lock.released.length, 1);
});

test("revocation reports the token that lost the grant, and a pending acquire after it owns", async (t) => {
  const lock = callHoldingLock(t, true);
  const seen: unknown[] = [];
  const off = onPlaybackRevoked((token) => seen.push(token));
  const held = await acquirePlayback("a");
  const pending = acquirePlayback("b");
  lock.revoke.fire?.();
  const later = await pending;
  assert.deepEqual(seen, [held]);
  assert.equal(currentPlaybackOwner(), later);
  releasePlayback(held);
  assert.equal(currentPlaybackOwner(), later, "the revoked token can't release the new grant");
  off();
});
