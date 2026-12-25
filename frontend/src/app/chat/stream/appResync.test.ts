import assert from "node:assert/strict";
import test from "node:test";
import { APP_RESYNC_EVENT, onAppResync, RESYNC_SPREAD_MS, type AppResyncReason } from "./appResync";

test("spread waits out a random delay after a reconnect only, and joins repeats", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(Math, "random", () => 0.5);
  const win = new EventTarget();
  const resync = (reason: AppResyncReason) => win.dispatchEvent(new CustomEvent(APP_RESYNC_EVENT, { detail: { reason, gapMs: 0 } }));
  const now: string[] = [];
  const spread: string[] = [];
  const offNow = onAppResync(({ reason }) => now.push(reason), win);
  const offSpread = onAppResync(({ reason }) => spread.push(reason), win, { spread: true });

  resync("connect");
  resync("wake");
  assert.deepEqual(spread, ["connect", "wake"], "a page load or a return to the tab doesn't wait");

  resync("reconnect");
  resync("online");
  assert.deepEqual(now, ["connect", "wake", "reconnect", "online"]);
  assert.equal(spread.length, 2);
  t.mock.timers.tick(RESYNC_SPREAD_MS / 2);
  assert.deepEqual(spread, ["connect", "wake", "reconnect"], "one refresh covers both");

  resync("reconnect");
  resync("wake");
  t.mock.timers.tick(RESYNC_SPREAD_MS);
  assert.deepEqual(spread.slice(3), ["wake"], "coming back to the tab ends the wait");

  resync("reconnect");
  offSpread();
  offNow();
  t.mock.timers.tick(RESYNC_SPREAD_MS);
  assert.equal(spread.length, 4, "an unmounted view doesn't refresh");
});
