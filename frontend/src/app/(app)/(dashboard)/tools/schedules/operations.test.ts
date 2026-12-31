import assert from "node:assert/strict";
import { test } from "node:test";
import { byNextRun, dayBounds, shiftDay, loadDayPlan, loadRecentRuns, loadScheduleIndex, loadScheduleViewIndex, mapLimited, runTurnUrl, visibleSchedules } from "./operations";
import type { PromptSchedule, ScheduleRun } from "./api";
const signal = new AbortController().signal;
const schedule = (id: string, extra: Partial<PromptSchedule> = {}) => ({ id, name: id, lifecycle: "active", timing: { kind: "interval", interval_seconds: 3600, timezone: "UTC" }, ...extra }) as PromptSchedule;

test("calendar navigation preserves local midnight across DST", () => {
  const old = process.env.TZ; process.env.TZ = "America/New_York";
  try {
    assert.equal(shiftDay("2026-03-08", 1), "2026-03-09");
    assert.equal(shiftDay("2026-11-01", -1), "2026-10-31");
    const spring = dayBounds("2026-03-08"), fall = dayBounds("2026-11-01");
    assert.equal(+spring.end - +spring.start, 23 * 3600000);
    assert.equal(+fall.end - +fall.start, 25 * 3600000);
  } finally { if (old === undefined) delete process.env.TZ; else process.env.TZ = old; }
});
test("schedules sort soonest first, then by name, with no next run last", () => {
  const rows = [schedule("none", { next_run_at: null }), schedule("late", { next_run_at: "2027-01-02T00:00:00Z" }), schedule("b", { next_run_at: "2027-01-01T00:00:00Z" }), schedule("a", { next_run_at: "2027-01-01T00:00:00Z" })];
  assert.deepEqual(rows.sort(byNextRun).map((row) => row.id), ["a", "b", "late", "none"]);
});
test("bounded reads preserve order and never exceed four concurrent requests", async () => {
  let active = 0, peak = 0;
  const result = await mapLimited([1, 2, 3, 4, 5, 6, 7], async (n) => { active++; peak = Math.max(peak, active); await new Promise((resolve) => setTimeout(resolve, 1)); active--; return n * 2; });
  assert.equal(peak, 4); assert.deepEqual(result, [2, 4, 6, 8, 10, 12, 14]);
});
test("day plan paginates beyond preview's ten occurrences and excludes paused schedules", async () => {
  const original = globalThis.fetch; const { start, end } = dayBounds("2027-01-15"); let calls = 0;
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /preview\?user=operator$/); assert.equal(init?.signal, signal); calls++;
    const body = JSON.parse(String(init?.body));
    assert.equal(body.count, 10);
    const all = Array.from({ length: 26 }, (_, i) => new Date(+start + i * 3600000).toISOString());
    return Response.json({ occurrences: all.filter((utc) => Date.parse(utc) > Date.parse(body.after)).slice(0, 10).map((utc) => ({ utc })) });
  };
  try {
    const result = await loadDayPlan("operator", [schedule("hourly"), schedule("paused", { lifecycle: "paused" })], "2027-01-15", signal);
    assert.equal(result.rows.length, 24); assert.equal(result.truncated, false); assert.equal(calls, 3);
    assert.equal(Date.parse(result.rows[0].at), +start); assert(result.rows.every((r) => Date.parse(r.at) < +end));
  } finally { globalThis.fetch = original; }
});
test("day plan signals high-frequency truncation rather than implying complete coverage", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => { const { after } = JSON.parse(String(init?.body)); return Response.json({ occurrences: Array.from({ length: 10 }, (_, i) => ({ utc: new Date(Date.parse(after) + (i + 1) * 60000).toISOString() })) }); };
  try { const result = await loadDayPlan("operator", [schedule("minute")], "2027-01-15", signal); assert.equal(result.rows.length, 100); assert.equal(result.truncated, true); }
  finally { globalThis.fetch = original; }
});
test("index loads all pages instead of silently mapping the first list page", async () => {
  const original = globalThis.fetch; const offsets: number[] = [];
  globalThis.fetch = async (url) => { const offset = Number(new URL(String(url), "http://test").searchParams.get("offset")); offsets.push(offset); return Response.json({ schedules: Array.from({ length: offset ? 1 : 100 }, (_, i) => schedule(String(offset + i))), total_count: 101 }); };
  try { const result = await loadScheduleIndex("operator", signal, {}); assert.equal(result.schedules.length, 101); assert.equal(result.truncated, false); assert.deepEqual(offsets, [0, 100]); }
  finally { globalThis.fetch = original; }
});
test("default index requests active and paused only, while explicit lifecycle and finished view include finished rows", async () => {
  const original = globalThis.fetch;
  const states = ["active", "paused", "completed", "cancelled"] as const;
  const requests: string[] = [];
  globalThis.fetch = async (url) => {
    const lifecycle = new URL(String(url), "http://test").searchParams.get("lifecycle") ?? "";
    requests.push(lifecycle);
    const matches = states.filter((state) => !lifecycle || state === lifecycle);
    return Response.json({ schedules: matches.map((state) => schedule(state, { lifecycle: state })), total_count: matches.length });
  };
  try {
    const defaultView = await loadScheduleViewIndex("operator", signal, {}, false);
    assert.deepEqual(visibleSchedules(defaultView.schedules, "", false).map((s) => s.id), ["active", "paused"]);
    assert.equal(defaultView.total_count, 2);
    assert.deepEqual(requests, ["active", "paused"]);
    const finishedView = await loadScheduleViewIndex("operator", signal, {}, true);
    assert.equal(visibleSchedules(finishedView.schedules, "", true).length, 4);
    const cancelled = await loadScheduleViewIndex("operator", signal, { lifecycle: "cancelled" }, false);
    assert.deepEqual(visibleSchedules(cancelled.schedules, "cancelled", false).map((s) => s.id), ["cancelled"]);
    assert.deepEqual(requests, ["active", "paused", "", "cancelled"]);
  } finally { globalThis.fetch = original; }
});
test("run log reads finished one-shot history despite the default list hiding it", async () => {
  const original = globalThis.fetch;
  const states = ["active", "completed", "cancelled"] as const;
  globalThis.fetch = async (url) => {
    const parsed = new URL(String(url), "http://test");
    if (parsed.pathname.endsWith("/runs")) return Response.json({ runs: [{ id: parsed.pathname, created_at: "2026-10-29T12:00:00Z" }], total_count: 1 });
    const lifecycle = parsed.searchParams.get("lifecycle");
    const matches = states.filter((state) => !lifecycle || state === lifecycle);
    return Response.json({ schedules: matches.map((state) => schedule(state, { lifecycle: state })), total_count: matches.length });
  };
  try {
    const defaultIndex = await loadScheduleViewIndex("operator", signal, {}, false);
    assert.deepEqual(defaultIndex.schedules.map((s) => s.id), ["active"]);
    const logIndex = await loadScheduleViewIndex("operator", signal, {}, true);
    const log = await loadRecentRuns("operator", visibleSchedules(logIndex.schedules, "", true), signal);
    assert.deepEqual(log.rows.map((r) => r.schedule.id).sort(), ["active", "cancelled", "completed"]);
  } finally { globalThis.fetch = original; }
});
test("recent log merges by time and discloses partial history", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => Response.json({ runs: [{ id: String(url), created_at: String(url).includes("/a/") ? "2027-01-01T00:00Z" : "2027-01-02T00:00Z" }], total_count: 50 });
  try { const result = await loadRecentRuns("operator", [schedule("a"), schedule("b")], signal); assert.deepEqual(result.rows.map((r) => r.schedule.id), ["b", "a"]); assert.equal(result.truncated, true); }
  finally { globalThis.fetch = original; }
});
test("failed day reads fail visibly, never appear as an empty successful plan", async () => {
  const original = globalThis.fetch; globalThis.fetch = async () => Response.json({ detail: "Unavailable" }, { status: 503 });
  try { await assert.rejects(loadDayPlan("operator", [schedule("a")], "2027-01-15", signal), /Unavailable/); }
  finally { globalThis.fetch = original; }
});
test("turn log links use actual turn IDs and do not fabricate message anchors", () => {
  assert.equal(runTurnUrl("a b", { turn_id: "turn/a" } as ScheduleRun), "/ops/turn-logs?turn_id=turn%2Fa&bot=a%20b");
  assert.equal(runTurnUrl("a", { turn_id: null } as ScheduleRun), null);
});
