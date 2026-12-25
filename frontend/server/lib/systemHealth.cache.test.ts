import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { getSystemHealth, invalidateSystemHealthCache, setVerdictPublisher, SYSTEM_HEALTH_CACHE_MS } from "./systemHealth";
import type { SystemHealthPayload } from "@/lib/systemHealth";

const published: SystemHealthPayload["status"][] = [];
beforeEach(() => {
  invalidateSystemHealthCache();
  published.length = 0;
  setVerdictPublisher(async (payload) => { published.push(payload.status); });
});
afterEach(() => setVerdictPublisher(null));

function fakeRun() {
  let runs = 0;
  let release: () => void = () => {};
  const run = () => {
    runs += 1;
    const n = runs;
    return new Promise<SystemHealthPayload>((resolve) => {
      release = () => resolve({ status: "ok", checkedAt: `run-${n}`, summary: { ok: 1, degraded: 0, down: 0 }, checks: [] });
    });
  };
  return { run, runs: () => runs, release: () => release() };
}

test("concurrent and near callers share one run; it expires after the window", async () => {
  let clock = 1_000;
  const now = () => clock;
  const f = fakeRun();
  const a = getSystemHealth({ run: f.run, now });
  const b = getSystemHealth({ run: f.run, now });
  f.release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(f.runs(), 1);
  assert.deepEqual([ra.cached, rb.cached], [false, true]);
  assert.equal(rb.payload.checkedAt, "run-1");

  clock += SYSTEM_HEALTH_CACHE_MS - 1;
  assert.equal((await getSystemHealth({ run: f.run, now })).payload.checkedAt, "run-1");
  assert.equal(f.runs(), 1);

  clock += 2;
  const c = getSystemHealth({ run: f.run, now });
  f.release();
  assert.equal((await c).payload.checkedAt, "run-2");
  assert.deepEqual(published, ["ok"], "concurrent readers and unchanged verdicts do not republish");
});

test("fresh and invalidation bypass the cached result", async () => {
  const now = () => 5_000;
  const f = fakeRun();
  const first = getSystemHealth({ run: f.run, now });
  f.release();
  await first;

  const fresh = getSystemHealth({ fresh: true, run: f.run, now });
  f.release();
  assert.equal((await fresh).payload.checkedAt, "run-2");

  invalidateSystemHealthCache();
  const after = getSystemHealth({ run: f.run, now });
  f.release();
  assert.equal((await after).payload.checkedAt, "run-3");
});

test("a fresh request during a run repeats it once, shared by everyone who asks", async () => {
  const f = fakeRun();
  const now = () => 5_000;
  const running = getSystemHealth({ run: f.run, now });
  const a = getSystemHealth({ fresh: true, run: f.run, now });
  const b = getSystemHealth({ fresh: true, run: f.run, now });
  f.release();
  assert.equal((await running).payload.checkedAt, "run-1");
  while (f.runs() < 2) await new Promise((r) => setTimeout(r, 0));
  f.release();
  assert.deepEqual((await Promise.all([a, b])).map((r) => r.payload.checkedAt), ["run-2", "run-2"]);
  assert.equal(f.runs(), 2);
});
