import assert from "node:assert/strict";
import test from "node:test";

import { OpsHealthClient } from "./opsHealth";
import { nextOpsWatchBackoffMs, watchOpsHealthChanges } from "./systemHealth";

/** Scripted ops: each call returns the next version or throws; stops the watcher when exhausted. */
function scripted(steps: (number | Error)[], seenLog: number[]) {
  let stop: () => void = () => {};
  const ops = {
    async waitForChange(seen: number) {
      seenLog.push(seen);
      const step = steps.shift();
      if (step === undefined) { stop(); throw new Error("done"); }
      if (step instanceof Error) throw step;
      return step;
    },
  };
  return { ops, setStop: (s: () => void) => { stop = s; } };
}

test("a version change reruns checks; the baseline and an unchanged hold do not", async () => {
  const seen: number[] = [];
  let runs = 0;
  const { ops, setStop } = scripted([7, 7, 8], seen);
  const w = watchOpsHealthChanges({ ops, refresh: async () => { runs += 1; }, sleep: async () => {} });
  setStop(w.stop);
  await w.done;
  assert.equal(runs, 1);
  assert.deepEqual(seen.slice(0, 3), [0, 7, 7]);
});

test("an error backs off, resyncs from 0 and refreshes once the stream returns", async () => {
  const seen: number[] = [];
  const sleeps: number[] = [];
  let runs = 0;
  const { ops, setStop } = scripted([3, new Error("down"), new Error("down"), 5], seen);
  const w = watchOpsHealthChanges({
    ops, refresh: async () => { runs += 1; }, sleep: async (ms) => { sleeps.push(ms); },
  });
  setStop(w.stop);
  await w.done;
  assert.deepEqual(sleeps, [1_000, 2_000]);
  assert.deepEqual(seen.slice(0, 4), [0, 3, 0, 0]);
  assert.equal(runs, 1); // one catch-up once ops answers again, not during the outage
  assert.equal(nextOpsWatchBackoffMs(10), 30_000);
});

test("waitForChange validates the ops reply", async () => {
  const urls: string[] = [];
  const ok = new OpsHealthClient("http://ops.test:8650/", async (url) => {
    urls.push(String(url));
    return Response.json({ schemaVersion: 1, version: 9 });
  });
  assert.equal(await ok.waitForChange(4), 9);
  assert.equal(urls[0], "http://ops.test:8650/v1/health/changes/4");
  const bad = new OpsHealthClient("http://ops.test", async () => Response.json({ schemaVersion: 1, version: "9" }));
  await assert.rejects(bad.waitForChange(0), /malformed/);
  const err = new OpsHealthClient("http://ops.test", async () => new Response("", { status: 404 }));
  await assert.rejects(err.waitForChange(0), /HTTP 404/);
});

test("a run publishes health_changed only when the client-visible verdict moves (TASK-2105 S4)", async () => {
  const { getSystemHealth, invalidateSystemHealthCache, setVerdictPublisher } = await import("./systemHealth");
  const sent: string[] = [];
  setVerdictPublisher(async (status) => { sent.push(status); });
  const run = (status: "ok" | "down", latencyMs: number, reason: string | null = null) => async () => ({
    status, checkedAt: new Date().toISOString(), summary: { ok: 1, degraded: 0, down: 0 },
    checks: [{ id: null, slug: "a", name: "A", group: "g", kind: "http" as const, critical: true, status, reason, latencyMs, since: "x" }],
  });
  try {
    await getSystemHealth({ fresh: true, run: run("ok", 3) });
    await getSystemHealth({ fresh: true, run: run("ok", 9) }); // latency only
    await getSystemHealth({ fresh: true, run: run("down", 9, "HTTP 500") });
    await getSystemHealth({ fresh: true, run: run("down", 9, "HTTP 502") }); // reason moved
    assert.deepEqual(sent, ["ok", "down", "down"]);
  } finally {
    setVerdictPublisher(null);
    invalidateSystemHealthCache();
  }
});

test("an ops change reaches open UIs only when the verdict moves, once (TASK-3177)", async () => {
  const { getSystemHealth, invalidateSystemHealthCache, refreshOnOpsChange, setVerdictPublisher } = await import("./systemHealth");
  const sent: string[] = [];
  setVerdictPublisher(async (status) => { sent.push(status); });
  const run = (status: "ok" | "down") => async () => ({
    status, checkedAt: new Date().toISOString(), summary: { ok: 1, degraded: 0, down: 0 },
    checks: [{ id: null, slug: "a", name: "A", group: "g", kind: "http" as const, critical: true, status, reason: null, latencyMs: 1, since: "x" }],
  });
  const fresh = (status: "ok" | "down") => () => getSystemHealth({ fresh: true, run: run(status) });
  try {
    await getSystemHealth({ fresh: true, run: run("ok") });
    assert.deepEqual(sent, ["ok"]);
    const inv = (n: number, gen = "a") => async () => ({ inventoryObservedAt: String(Math.random()), catalogObservedAt: "x", catalogFresh: true,
      services: [{ id: "p.app", project: "p", service: "app", capabilities: [],
        instances: Array.from({ length: n }, (_, i) => ({ instanceId: `${gen}${i}`, name: `app-${i}`, state: "running", health: null, startedAt: null, restartCount: 0 })) }] });
    await refreshOnOpsChange({ run: fresh("ok"), inventory: inv(2) }); // first change after boot, no baseline: published (could be a real 1 -> 2)
    assert.deepEqual(sent, ["ok", "ok"]);
    await refreshOnOpsChange({ run: fresh("ok"), inventory: inv(2) }); // gate/job churn, nothing visible moved: silent
    assert.deepEqual(sent, ["ok", "ok"]);
    await refreshOnOpsChange({ run: fresh("ok"), inventory: inv(2, "b") }); // same-name container replaced (new id): published
    assert.deepEqual(sent, ["ok", "ok", "ok"]);
    await refreshOnOpsChange({ run: fresh("down"), inventory: inv(2, "b") }); // verdict moved: published once
    assert.deepEqual(sent, ["ok", "ok", "ok", "down"]);
  } finally {
    setVerdictPublisher(null);
    invalidateSystemHealthCache();
  }
});
