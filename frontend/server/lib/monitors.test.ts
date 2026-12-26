// TASK-1712 slice 1: damping, body rules, cadence and config validation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { monitorsWriterEnabled, nextMonitorState, noteProbed, probeDue, resetProbeTimes, type MonitorSnapshot } from "./monitors";
import { evaluateBodyRules, evaluateHttp, jsonPathValue } from "./systemHealth";
import { validateHealthCheckInput } from "@/lib/systemHealth";

const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s));

function run(statuses: ("ok" | "down" | "degraded")[], config = {}) {
  let snap: MonitorSnapshot | null = null;
  const events: string[] = [];
  statuses.forEach((status, i) => {
    const { next, event } = nextMonitorState(snap, status, config, t(i));
    snap = next;
    if (event) events.push(`${event}@${i}`);
  });
  return { snap: snap as MonitorSnapshot | null, events };
}

test("nextMonitorState: opens after failAfter failures and closes after recoverAfter successes", () => {
  const { snap, events } = run(["ok", "down", "down", "down", "ok", "ok"]);
  assert.deepEqual(events, ["open@3", "close@5"]);
  assert.equal(snap?.state, "up");
  assert.equal(snap?.since.getTime(), t(5).getTime());
});

test("nextMonitorState: a flap shorter than the threshold opens nothing", () => {
  assert.deepEqual(run(["down", "down", "ok", "down", "down", "ok"]).events, []);
});

test("nextMonitorState: a single success mid-outage doesn't close it; degraded counts as failure", () => {
  assert.deepEqual(run(["degraded", "down", "down", "ok", "down", "ok", "ok"]).events, ["open@2", "close@6"]);
});

test("nextMonitorState: per-row thresholds", () => {
  assert.deepEqual(run(["down", "ok"], { failAfter: 1, recoverAfter: 1 }).events, ["open@0", "close@1"]);
});

test("evaluateBodyRules: assertion", () => {
  assert.equal(evaluateBodyRules({ status: "ok" }, { assert: { path: "$.status", equals: "ok" } }), null);
  assert.equal(evaluateBodyRules({ status: "bad" }, { assert: { path: "status", equals: "ok" } })?.reason, 'status is "bad", expected "ok"');
  assert.match(evaluateBodyRules({}, { assert: { path: "a.b", equals: 1 } })!.reason!, /missing/);
  assert.equal(jsonPathValue({ a: [{ b: 2 }] }, "a.0.b"), 2);
});

test("evaluateBodyRules: freshness by timestamp, epoch and age", () => {
  const now = Date.UTC(2026, 0, 1, 12);
  const fresh = { freshness: { path: "last", maxAgeSeconds: 600 } };
  assert.equal(evaluateBodyRules({ last: new Date(now - 60_000).toISOString() }, fresh, now), null);
  assert.equal(evaluateBodyRules({ last: (now - 60_000) / 1000 }, fresh, now), null);
  assert.equal(evaluateBodyRules({ last: now - 60_000 }, fresh, now), null);
  assert.match(evaluateBodyRules({ last: new Date(now - 3_600_000).toISOString() }, fresh, now)!.reason!, /^stale: last is 60 minutes old \(max 10 minutes\)/);
  assert.match(evaluateBodyRules({ last: "never" }, fresh, now)!.reason!, /not a timestamp/);
  const age = { freshness: { path: "age", maxAgeSeconds: 10, value: "age" as const } };
  assert.equal(evaluateBodyRules({ age: 5 }, age, now), null);
  assert.equal(evaluateBodyRules({ age: 50 }, age, now)?.status, "down");
});

test("evaluateHttp: a row with rules ignores stray false fields; status failures still win", () => {
  assert.equal(evaluateHttp(200, { status: "ok", cache: false }, { assert: { path: "status", equals: "ok" } }).status, "ok");
  assert.equal(evaluateHttp(200, { cache: false }, {}).status, "down");
  assert.equal(evaluateHttp(503, { status: "ok" }, { assert: { path: "status", equals: "ok" } }).reason, "HTTP 503");
});

test("probeDue: interval rows wait; others probe every run", () => {
  resetProbeTimes();
  assert.equal(probeDue("a", {}, 0), true);
  noteProbed("a", 0);
  assert.equal(probeDue("a", {}, 1), true);
  noteProbed("b", 0);
  assert.equal(probeDue("b", { intervalSeconds: 300 }, 60_000), false);
  assert.equal(probeDue("b", { intervalSeconds: 300 }, 300_000), true);
  assert.equal(probeDue("never", { intervalSeconds: 300 }, 0), true);
});

test("monitorsWriterEnabled: dormant unless set", () => {
  assert.equal(monitorsWriterEnabled({}), false);
  assert.equal(monitorsWriterEnabled({ BAWTHUB_MONITORS_WRITER: "0" }), false);
  assert.equal(monitorsWriterEnabled({ BAWTHUB_MONITORS_WRITER: "1" }), true);
});

test("validateHealthCheckInput: monitor config", () => {
  const ok = validateHealthCheckInput({ config: {
    assert: { path: "$.status", equals: "ok" }, freshness: { path: "last", maxAgeSeconds: 600 },
    intervalSeconds: 300, failAfter: 2, recoverAfter: 1,
  } }, true);
  assert.equal(ok.ok, true);
  for (const config of [
    { assert: { path: "a b", equals: 1 } }, { assert: { path: "a", equals: {} } },
    { freshness: { path: "a", maxAgeSeconds: 0 } }, { freshness: { path: "a", maxAgeSeconds: 5, value: "x" } },
    { intervalSeconds: 30 }, { failAfter: 0 }, { recoverAfter: 21 },
  ]) assert.equal(validateHealthCheckInput({ config }, true).ok, false, JSON.stringify(config));
});

test("definitionSignature: any edit or a recreated row changes it, so interval reuse probes again", async () => {
  const { definitionSignature } = await import("./systemHealth");
  const base = { id: "a", slug: "s", name: "S", group: "G", kind: "http" as const, target: "http://x/h", config: { intervalSeconds: 86_400 }, enabled: true, critical: false, position: 0 };
  const sig = definitionSignature(base);
  assert.equal(definitionSignature({ ...base, position: 3, enabled: true }), sig);
  for (const edit of [{ target: "http://y/h" }, { critical: true }, { name: "T" }, { id: "b" }, { kind: "service" as const }, { config: { intervalSeconds: 3600 } }]) {
    assert.notEqual(definitionSignature({ ...base, ...edit }), sig, JSON.stringify(edit));
  }
});

test("silencing: mutedUntil and weekly maintenance windows, including overnight", async () => {
  const { inMaintenance, monitorSilenced } = await import("@/lib/systemHealth");
  const mon = new Date("2026-01-05T10:30:00Z"); // a Monday
  assert.equal(monitorSilenced({ mutedUntil: "2026-01-05T11:00:00Z" }, mon), true);
  assert.equal(monitorSilenced({ mutedUntil: "2026-01-05T10:00:00Z" }, mon), false);
  assert.equal(inMaintenance({ days: [1], start: "10:00", end: "11:00", timeZone: "UTC" }, mon), true);
  assert.equal(inMaintenance({ days: [2], start: "10:00", end: "11:00", timeZone: "UTC" }, mon), false);
  assert.equal(inMaintenance({ days: [1], start: "05:00", end: "06:00", timeZone: "America/New_York" }, mon), true);
  // Sunday 23:00–01:00 covers Monday 00:30 but not Monday 23:30.
  const overnight = { days: [0], start: "23:00", end: "01:00", timeZone: "UTC" };
  assert.equal(inMaintenance(overnight, new Date("2026-01-05T00:30:00Z")), true);
  assert.equal(inMaintenance(overnight, new Date("2026-01-05T23:30:00Z")), false);
});

test("validation: mute and maintenance", () => {
  const ok = validateHealthCheckInput({ config: { mutedUntil: "2026-01-05T11:00:00Z", maintenance: { days: [3, 1, 1], start: "02:00", end: "03:00", timeZone: "UTC" } } }, true);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.value.config?.maintenance?.days, [1, 3]);
  for (const config of [{ mutedUntil: "soon" }, { maintenance: { days: [], start: "02:00", end: "03:00" } },
    { maintenance: { days: [7], start: "02:00", end: "03:00" } }, { maintenance: { days: [1], start: "2:00", end: "03:00" } },
    { maintenance: { days: [1], start: "02:00", end: "02:00" } }, { maintenance: { days: [1], start: "02:00", end: "03:00", timeZone: "Mars/Base" } }]) {
    assert.equal(validateHealthCheckInput({ config }, true).ok, false, JSON.stringify(config));
  }
});
