import assert from "node:assert/strict";
import test from "node:test";
import { holdWakeLock } from "./useWakeLock";

function fakeSentinel() {
  const sentinel = { released: false, releases: 0, release: async () => { sentinel.released = true; sentinel.releases += 1; } };
  return sentinel;
}

function fakeDoc() {
  const listeners = new Set<() => void>();
  return {
    visibilityState: "visible" as DocumentVisibilityState,
    addEventListener: (_: "visibilitychange", l: () => void) => listeners.add(l),
    removeEventListener: (_: "visibilitychange", l: () => void) => listeners.delete(l),
    fire() { for (const l of listeners) l(); },
    listeners,
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("wake lock is re-acquired when the page becomes visible again", async () => {
  const locks: ReturnType<typeof fakeSentinel>[] = [];
  const api = { request: async () => { const l = fakeSentinel(); locks.push(l); return l as unknown as WakeLockSentinel; } };
  const doc = fakeDoc();
  const stop = holdWakeLock(api, doc);
  await tick();
  assert.equal(locks.length, 1);
  // Browser releases the lock while hidden.
  locks[0].released = true;
  doc.visibilityState = "hidden";
  doc.fire();
  await tick();
  assert.equal(locks.length, 1);
  doc.visibilityState = "visible";
  doc.fire();
  await tick();
  assert.equal(locks.length, 2);
  stop();
  assert.equal(locks[1].releases, 1);
  assert.equal(doc.listeners.size, 0);
});

test("a stop before the request resolves releases the late lock", async () => {
  let resolve!: (l: WakeLockSentinel) => void;
  const api = { request: () => new Promise<WakeLockSentinel>((r) => { resolve = r; }) };
  const stop = holdWakeLock(api, fakeDoc());
  stop();
  const late = fakeSentinel();
  resolve(late as unknown as WakeLockSentinel);
  await tick();
  assert.equal(late.releases, 1);
});
