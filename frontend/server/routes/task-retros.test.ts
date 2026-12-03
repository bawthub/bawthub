import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { createTaskRetroRoutes } from "./task-retros";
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
      calls.push(args); return { ...summarizeRetro([], 0, 0, new Map(), null),
        start: args[1], end: args[2], warnings: [], tasks: [], unattributed: fixture.totals };
    },
  }));
  return app;
}
test("retro scopes user from middleware, returns no turn or trigger identifiers", async () => {
  const calls: unknown[] = [];
  const app = appFor("person", calls);
  assert.equal((await app.request("/api/tasks/retros/task/TASK-1?userId=spoofed")).status, 403);
  const res = await app.request("/api/tasks/retros/task/TASK-1?userId=person");
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [["TASK-1", "person"]]);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.text();
  assert.doesNotMatch(body, /trigger_message_id|token_usage_json|user_prompt/);
});
test("weekly boundary is a half-open Monday UTC week", async () => {
  const calls: unknown[] = [];
  const app = appFor("person", calls);
  assert.equal((await app.request("/api/tasks/retros/weekly?week=2026-11-02")).status, 200);
  assert.deepEqual(calls, [["person", "2026-11-02T00:00:00.000Z", "2026-11-09T00:00:00.000Z", { bots: [], roles: [] }]]);
  for (const week of ["2026-11-03", "not-a-date", "2026-02-30", ""]) {
    assert.equal((await app.request(`/api/tasks/retros/weekly?week=${week}`)).status, 400);
  }
  assert.equal(calls.length, 1);
});
test("range and filters: from/to inclusive whole UTC days, bots and roles passed through", async () => {
  const calls: unknown[] = [];
  const app = appFor("person", calls);
  assert.equal((await app.request("/api/tasks/retros/weekly?from=2026-11-25&to=2026-12-01&bots=al,vex,al&roles=coder")).status, 200);
  assert.deepEqual(calls, [["person", "2026-11-25T00:00:00.000Z", "2026-12-02T00:00:00.000Z", { bots: ["al", "vex"], roles: ["coder"] }]]);
  for (const q of ["from=2026-12-02&to=2026-12-01", "from=2026-01-01&to=2026-06-01", "from=2026-11-01", "from=x&to=2026-11-02",
    "from=2026-11-01&to=2026-11-02&roles=boss"]) {
    assert.equal((await app.request(`/api/tasks/retros/weekly?${q}`)).status, 400, q);
  }
  assert.equal(calls.length, 1);
});
test("invalid task reference is rejected before loading", async () => {
  const calls: unknown[] = [];
  assert.equal((await appFor("person", calls).request("/api/tasks/retros/task/bad%21ref")).status, 400);
  assert.equal(calls.length, 0);
});
