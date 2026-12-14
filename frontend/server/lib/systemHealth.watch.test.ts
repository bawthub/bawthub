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
  setVerdictPublisher(async (payload) => { sent.push(payload.status); });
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

test("an ops change sends the verdict only when it moves, and the Services rows only when they move (TASK-3177, TASK-3210)", async () => {
  const { getSystemHealth, invalidateSystemHealthCache, refreshOnOpsChange, setVerdictPublisher } = await import("./systemHealth");
  const sent: string[] = [];
  const rows: string[][] = [];
  setVerdictPublisher(async (payload) => { sent.push(payload.status); assert.ok(Array.isArray(payload.checks)); },
    async (view) => { rows.push((view as { services: { instances: { instanceId: string }[] }[] }).services[0].instances.map((i) => i.instanceId)); });
  process.env.BAWTHUB_DOCKER_PROJECTS = "p";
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
    await refreshOnOpsChange({ run: fresh("ok"), inventory: inv(2) }); // first change after boot, no baseline: rows sent (could be a real 1 -> 2)
    assert.deepEqual([sent, rows], [["ok"], [["a0", "a1"]]]);
    await refreshOnOpsChange({ run: fresh("ok"), inventory: inv(2) }); // gate/job churn, nothing visible moved: silent
    assert.deepEqual([sent, rows], [["ok"], [["a0", "a1"]]]);
    await refreshOnOpsChange({ run: fresh("ok"), inventory: inv(2, "b") }); // same-name container replaced (new id): rows sent, no health event
    assert.deepEqual([sent, rows], [["ok"], [["a0", "a1"], ["b0", "b1"]]]);
    await refreshOnOpsChange({ run: fresh("down"), inventory: inv(2, "b") }); // verdict moved: verdict sent once, rows unchanged
    assert.deepEqual([sent, rows], [["ok", "down"], [["a0", "a1"], ["b0", "b1"]]]);
    // An inventory outage is sent once, and recovery to the same rows is sent too.
    const failing = async () => { throw new Error("ops down"); };
    setVerdictPublisher(async (payload) => { sent.push(payload.status); },
      async (view) => { rows.push("error" in view ? ["error"] : (view as { services: { instances: { instanceId: string }[] }[] }).services[0].instances.map((i) => i.instanceId)); });
    // Replacing the publisher resets the baseline: seed it with good rows again.
    await refreshOnOpsChange({ run: fresh("down"), inventory: inv(2, "b") });
    await refreshOnOpsChange({ run: fresh("down"), inventory: failing });
    await refreshOnOpsChange({ run: fresh("down"), inventory: failing });
    await refreshOnOpsChange({ run: fresh("down"), inventory: inv(2, "b") });
    assert.deepEqual(rows.slice(2), [["b0", "b1"], ["error"], ["b0", "b1"]]);
  } finally {
    delete process.env.BAWTHUB_DOCKER_PROJECTS;
    setVerdictPublisher(null);
    invalidateSystemHealthCache();
  }
});
