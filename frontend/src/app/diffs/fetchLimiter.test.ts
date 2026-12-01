import assert from "node:assert/strict";
import test from "node:test";
import { createFetchLimiter } from "./fetchLimiter";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

test("never exceeds max concurrency and drains the queue", async () => {
  const limiter = createFetchLimiter(4);
  let inFlight = 0;
  let peak = 0;
  const gates = Array.from({ length: 12 }, deferred);
  const runs = gates.map((gate, index) => limiter.run(async () => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await gate.promise;
    inFlight -= 1;
    return index;
  }));
  assert.equal(limiter.active, 4);
  assert.equal(limiter.queued, 8);
  gates.forEach((gate) => gate.resolve());
  assert.deepEqual(await Promise.all(runs), gates.map((_, i) => i));
  assert.equal(peak, 4);
  assert.equal(limiter.active, 0);
});

test("priority jobs (jump targets) start before older queued work", async () => {
  const limiter = createFetchLimiter(1);
  const started: string[] = [];
  const blocker = deferred();
  const first = limiter.run(async () => { started.push("first"); await blocker.promise; });
  const low = limiter.run(async () => { started.push("low"); });
  const high = limiter.run(async () => { started.push("high"); }, { priority: 10 });
  blocker.resolve();
  await Promise.all([first, low, high]);
  assert.deepEqual(started, ["first", "high", "low"]);
});

test("aborted queued jobs never start", async () => {
  const limiter = createFetchLimiter(1);
  const blocker = deferred();
  const first = limiter.run(() => blocker.promise);
  const controller = new AbortController();
  let started = false;
  const obsolete = limiter.run(async () => { started = true; }, { signal: controller.signal });
  controller.abort();
  await assert.rejects(obsolete, { name: "AbortError" });
  blocker.resolve();
  await first;
  assert.equal(started, false);
  assert.equal(limiter.queued, 0);
});
