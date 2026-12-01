import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FEED_REFRESH_EVENTS, installFeedRefreshTriggers } from "./feedRefreshTriggers";

for (const name of ["app:turn-complete", "notifications:refresh", "app:resync"]) {
  test(`TASK-1672: ${name} refreshes the notification feed`, () => {
    const win = new EventTarget();
    let n = 0;
    const off = installFeedRefreshTriggers(() => { n += 1; }, { win });
    win.dispatchEvent(new Event(name));
    assert.equal(n, 1);
    off();
    win.dispatchEvent(new Event(name));
    assert.equal(n, 1, "uninstall removes the listener");
  });
}

test("TASK-1184: raw wake events no longer refresh the feed; app:resync covers them", () => {
  const win = new EventTarget();
  let n = 0;
  const off = installFeedRefreshTriggers(() => { n += 1; }, { win });
  for (const name of ["app:sse-connected", "pageshow", "online", "focus", "visibilitychange"]) win.dispatchEvent(new Event(name));
  assert.equal(n, 0);
  off();
});

test("TASK-1183: a state_changed frame naming notifications refreshes; other topics don't", () => {
  const win = new EventTarget();
  let n = 0;
  const off = installFeedRefreshTriggers(() => { n += 1; }, { win });
  win.dispatchEvent(new CustomEvent("app:state-changed", { detail: { topics: ["ops_jobs"] } }));
  assert.equal(n, 0);
  win.dispatchEvent(new CustomEvent("app:state-changed", { detail: { topics: ["ops_jobs", "notifications"] } }));
  assert.equal(n, 1);
  off();
  win.dispatchEvent(new CustomEvent("app:state-changed", { detail: { topics: ["notifications"] } }));
  assert.equal(n, 1, "uninstall removes the listener");
});

test("TASK-1672: exactly the documented events", () => {
  assert.deepEqual([...FEED_REFRESH_EVENTS].sort(), ["app:resync", "app:turn-complete", "notifications:refresh"]);
});

test("TASK-1672: the bell feed query does not poll (Operator: no polling)", () => {
  const src = readFileSync(new URL("../NotificationCenterControl.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /refetchInterval/);
  assert.match(src, /installFeedRefreshTriggers\(/);
});
