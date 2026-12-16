import assert from "node:assert/strict";
import test from "node:test";

import { AppStillDownError, failedBeforeAppReached, heldSendCount, holdSendUntilAppBack, resetHeldSendsForTest } from "./appDownHold";
import type { onAppResync } from "./appResync";
import { SteerRequestError } from "./steerRequest";

const lookup = (detail: string) => new SteerRequestError(null, `Could not verify the active turn: ${detail}`, "lookup");
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A fake app:resync source: `fire()` announces the app is back. */
function resyncSource() {
  const source = { fire: () => {}, listening: 0 };
  const listen: typeof onAppResync = (handler) => {
    source.listening++;
    source.fire = () => handler({ reason: "reconnect" } as Parameters<typeof handler>[0]);
    return () => { source.listening--; };
  };
  return { source, listen };
}

const entry = (text: string, send: () => Promise<void>) => ({ botId: "b", messageId: text, text, send });

test.afterEach(() => resetHeldSendsForTest());

test("holds a lookup the restarting app answered with 502/503/504 or not at all", () => {
  for (const detail of ["turn-state lookup failed: HTTP 502", "turn-state lookup failed: HTTP 503",
    "turn-state lookup failed: HTTP 504", "turn-state lookup failed: Failed to fetch"]) {
    assert.equal(failedBeforeAppReached(lookup(detail)), true, detail);
  }
});

test("does not hold other failures", () => {
  assert.equal(failedBeforeAppReached(lookup("turn-state lookup failed: HTTP 401")), false);
  assert.equal(failedBeforeAppReached(lookup("multiple active turns found; refusing to guess which run to steer")), false);
  assert.equal(failedBeforeAppReached(new SteerRequestError(502, "turn-state lookup failed: HTTP 502")), false);
  assert.equal(failedBeforeAppReached(new Error("turn-state lookup failed: HTTP 502")), false);
});

test("sends held messages in order, one at a time, when the app is back", async () => {
  const { source, listen } = resyncSource();
  const sent: string[] = [];
  let inFlight = 0;
  const send = (text: string) => async () => {
    inFlight++;
    assert.equal(inFlight, 1);
    await Promise.resolve();
    sent.push(text);
    inFlight--;
  };
  holdSendUntilAppBack(entry("one", send("one")), listen);
  holdSendUntilAppBack(entry("two", send("two")), listen);
  assert.equal(heldSendCount(), 2);
  assert.equal(source.listening, 1);
  source.fire();
  await settle();
  assert.deepEqual(sent, ["one", "two"]);
  assert.equal(heldSendCount(), 0);
  assert.equal(source.listening, 0);
});

test("a retry that hits the outage again stays first and waits for the next resync", async () => {
  const { source, listen } = resyncSource();
  const sent: string[] = [];
  let down = true;
  holdSendUntilAppBack(entry("one", async () => {
    if (down) { down = false; throw new AppStillDownError(); }
    sent.push("one");
  }), listen);
  holdSendUntilAppBack(entry("two", async () => { sent.push("two"); }), listen);
  source.fire();
  await settle();
  assert.deepEqual(sent, []);
  assert.equal(heldSendCount(), 2);
  source.fire();
  await settle();
  assert.deepEqual(sent, ["one", "two"]);
});

test("a new message held during a retry goes behind the older ones", async () => {
  const { source, listen } = resyncSource();
  const sent: string[] = [];
  let down = true;
  holdSendUntilAppBack(entry("one", async () => {
    if (down) {
      holdSendUntilAppBack(entry("three", async () => { sent.push("three"); }), listen);
      down = false;
      throw new AppStillDownError();
    }
    sent.push("one");
  }), listen);
  holdSendUntilAppBack(entry("two", async () => { sent.push("two"); }), listen);
  source.fire();
  await settle();
  source.fire();
  await settle();
  assert.deepEqual(sent, ["one", "two", "three"]);
});
