import assert from "node:assert/strict";
import test from "node:test";
import { testFromPhone } from "./phoneTest";

/** A clock that only moves while the test waits between tries. */
function clock() {
  let time = 0;
  return { now: () => time, wait: async (ms: number) => { time += ms; }, wifi: () => false };
}
const offline = async () => { throw new Error("offline"); };

test("the phone keeps trying while a new approval arrives", async () => {
  let tries = 0;
  const reach = async () => { if (++tries < 4) throw new Error("not yet"); };
  assert.equal(await testFromPhone(reach, new AbortController().signal, clock()), "passed");
  assert.equal(tries, 4);
});

test("it gives up after a minute", async () => {
  const time = clock();
  assert.equal(await testFromPhone(offline, new AbortController().signal, time), "failed");
  assert.equal(time.now(), 60_000);
});

test("a phone on Wi-Fi proves nothing, even one that rejoined it halfway", async () => {
  let reached = 0;
  assert.equal(await testFromPhone(async () => { reached += 1; }, new AbortController().signal, { ...clock(), wifi: () => true }), "on-wifi");
  assert.equal(reached, 0);
  let tries = 0;
  assert.equal(await testFromPhone(async () => { tries += 1; throw new Error("lost"); }, new AbortController().signal, { ...clock(), wifi: () => tries > 0 }), "on-wifi");
});

test("cancelling ends a try that never answers", async () => {
  const cancel = new AbortController();
  const hangs = (signal: AbortSignal) => new Promise<void>((_, fail) => signal.addEventListener("abort", () => fail(new Error("aborted"))));
  const result = testFromPhone(hangs, cancel.signal, clock());
  cancel.abort();
  assert.equal(await result, "cancelled");
});
