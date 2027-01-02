import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { createTaskRetroRoutes } from "./task-retros";
import { timeSlots, usageTimeline } from "../../src/lib/usageTimeline";
import { retroProcess, summarizeRetro, type TaskRetro } from "../../src/lib/taskRetro";

const fixture: TaskRetro = { ...summarizeRetro([], 0, 0, new Map(), null),
  task: { shortId: "TASK-1", title: "Fixture", status: "COMPLETED" },
  process: retroProcess("2026-11-01T00:00:00Z", "COMPLETED", [], [], [], 0), warnings: [] };
function appFor(user: string | null, calls: unknown[]) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    if (user) setRequestUser(c, { id: user, email: null, via: "proxy" });
    await next();
  });
  app.route("/", createTaskRetroRoutes({
    loadTaskRetro: async (...args) => { calls.push(args); return fixture; },
    loadWeeklyRetro: async (...args) => {
      calls.push(args);
      const timeline = usageTimeline([], timeSlots(args[0], args[1], "UTC"));
      return { ...summarizeRetro([], 0, 0, new Map(), null),
        start: args[0], end: args[1], timeline, usage: timeline, botTokens: {}, warnings: [], tasks: [], unattributed: fixture.totals, spend: [], deletedBots: [] };
    },
  }));
  return app;
}
test("retro refuses another user and returns no turn or trigger identifiers", async () => {
  const calls: unknown[] = [];
  const app = appFor("person", calls);
  assert.equal((await app.request("/api/tasks/retros/task/TASK-1?userId=spoofed")).status, 403);
  const res = await app.request("/api/tasks/retros/task/TASK-1?userId=person");
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [["TASK-1"]]);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.text();
  assert.doesNotMatch(body, /trigger_message_id|token_usage_json|user_prompt/);
});
test("weekly boundary is a half-open Monday UTC week", async () => {
  const calls: unknown[] = [];
  const app = appFor("person", calls);
  assert.equal((await app.request("/api/tasks/retros/weekly?week=2026-11-02")).status, 200);
  assert.deepEqual(calls, [["2026-11-02T00:00:00.000Z", "2026-11-09T00:00:00.000Z", { bots: [], roles: [] }, "UTC"]]);
  for (const week of ["2026-11-03", "not-a-date", "2026-02-30", ""]) {
    assert.equal((await app.request(`/api/tasks/retros/weekly?week=${week}`)).status, 400);
  }
  assert.equal(calls.length, 1);
});
test("range and filters: from/to inclusive whole UTC days, bots and roles passed through", async () => {
  const calls: unknown[] = [];
  const app = appFor("person", calls);
  assert.equal((await app.request("/api/tasks/retros/weekly?from=2026-11-25&to=2026-12-01&bots=al,vex,al&roles=coder")).status, 200);
  assert.deepEqual(calls, [["2026-11-25T00:00:00.000Z", "2026-12-02T00:00:00.000Z", { bots: ["al", "vex"], roles: ["coder"] }, "UTC"]]);
  for (const q of ["from=2026-12-02&to=2026-12-01", "from=2026-01-01&to=2026-06-01", "from=2026-11-01", "from=x&to=2026-11-02",
    "from=2026-11-01&to=2026-11-02&roles=boss"]) {
    assert.equal((await app.request(`/api/tasks/retros/weekly?${q}`)).status, 400, q);
  }
  assert.equal(calls.length, 1);
});
test("days are the reader's own, through a clock change, and 92 of them are allowed", async () => {
  const calls: unknown[][] = [];
  const app = appFor("person", calls);
  const bounds = async (query: string) => {
    assert.equal((await app.request(`/api/tasks/retros/weekly?${query}`)).status, 200, query);
    return calls.at(-1)!.slice(0, 2);
  };
  assert.deepEqual(await bounds("from=2026-11-01&to=2026-11-01&timeZone=America/New_York"), ["2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z"]);
  assert.deepEqual(await bounds("week=2026-11-02&timeZone=Asia/Kolkata"), ["2026-11-01T18:30:00.000Z", "2026-11-08T18:30:00.000Z"]);
  assert.deepEqual(await bounds("from=2026-09-01&to=2026-12-01&timeZone=America/New_York"), ["2026-09-01T04:00:00.000Z", "2026-12-02T05:00:00.000Z"]);
  assert.equal(calls.at(-1)![3], "America/New_York");
  for (const q of ["from=2026-09-01&to=2026-12-02&timeZone=America/New_York", "from=2026-11-01&to=2026-11-01&timeZone=Mars/Base"]) {
    assert.equal((await app.request(`/api/tasks/retros/weekly?${q}`)).status, 400, q);
  }
});
test("range=24h is the exact 24 hours ending now, or at a given time", async () => {
  const calls: unknown[] = [];
  const app = appFor("person", calls);
  const before = Date.now();
  assert.equal((await app.request("/api/tasks/retros/weekly?range=24h&bots=al")).status, 200);
  const [start, end, filter] = calls[0] as [string, string, unknown];
  assert.ok(Date.parse(end) >= before && Date.parse(end) <= Date.now());
  assert.equal(Date.parse(end) - Date.parse(start), 86_400_000);
  assert.deepEqual(filter, { bots: ["al"], roles: [] });
  assert.equal((await app.request("/api/tasks/retros/weekly?range=24h&end=2026-12-02T18:30:00.000Z")).status, 200);
  assert.deepEqual((calls[1] as string[]).slice(0, 2), ["2026-12-01T18:30:00.000Z", "2026-12-02T18:30:00.000Z"]);
  assert.equal((await app.request("/api/tasks/retros/weekly?range=24h&end=soon")).status, 400);
  assert.equal(calls.length, 2);
});
test("invalid task reference is rejected before loading", async () => {
  const calls: unknown[] = [];
  assert.equal((await appFor("person", calls).request("/api/tasks/retros/task/bad%21ref")).status, 400);
  assert.equal(calls.length, 0);
});
