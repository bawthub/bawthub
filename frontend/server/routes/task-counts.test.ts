import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import type { SessionLookup } from "../lib/auth/runtime";
import { createUserGuard } from "../lib/identity/userGuard";
import type { UserDirectory } from "../lib/identity/userDirectory";
import { createServiceAuth } from "../middleware/serviceAuth";
import { createTaskCountRoutes } from "./task-counts";

test("counts default to bot/status grouping, return sparse counts, and never cache", async () => {
  let reads = 0;
  const counts = { "bot-a": { IN_PROGRESS: 2, WAITING: 1 }, "bot-b": { REVIEW: 3 } };
  const app = createTaskCountRoutes(async () => { reads += 1; return counts; });
  for (const path of ["/api/tasks/counts", "/api/tasks/counts?group=agentBotId,status"]) {
    const response = await app.request(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), counts);
  }
  assert.equal(reads, 2);
});

test("unsupported or repeated grouping is rejected before storage", async () => {
  let reads = 0;
  const app = createTaskCountRoutes(async () => { reads += 1; return {}; });
  for (const query of ["group=", "group=status", "group=status,agentBotId", "group=unknown", "group=agentBotId,status&group=agentBotId,status"]) {
    const response = await app.request(`/api/tasks/counts?${query}`);
    assert.equal(response.status, 400, query);
    assert.deepEqual(await response.json(), { error: "group must be agentBotId,status" });
  }
  assert.equal(reads, 0);
});

const directory: UserDirectory = {
  has: async (id) => id === "fixture-user",
  size: async () => 1,
  list: async () => ["fixture-user"],
  invalidate: () => {},
};

test("counts share task-read admission for selected users, sessions and service callers", async () => {
  const token = "task-counts-test-service-token-not-a-real-secret";
  const previous = process.env.BAWTHUB_SERVICE_TOKEN;
  process.env.BAWTHUB_SERVICE_TOKEN = token;
  try {
    const scenarios: Array<{
      lookup?: SessionLookup;
      headers?: Record<string, string>;
      expected: number;
    }> = [
      { expected: 401 },
      { headers: { "X-BawtHub-Subject": "unknown" }, expected: 401 },
      { headers: { "X-BawtHub-Subject": "fixture-user" }, expected: 200 },
      { headers: { "x-agent-bot-id": "fixture-bot" }, expected: 401 },
      { lookup: { status: "none" }, headers: { "X-BawtHub-Subject": "fixture-user" }, expected: 401 },
      { lookup: { status: "user", user: { entityId: "fixture-user", email: null, role: "admin" } }, expected: 200 },
      { lookup: { status: "unavailable" }, expected: 503 },
      { lookup: { status: "unavailable" }, headers: { authorization: `Bearer ${token}`, "x-agent-bot-id": "fixture-bot" }, expected: 200 },
      { lookup: { status: "none" }, headers: { authorization: `Bearer ${"x".repeat(40)}`, "x-agent-bot-id": "fixture-bot" }, expected: 401 },
    ];
    for (const scenario of scenarios) {
      let reads = 0;
      const app = new Hono<AppEnv>();
      app.use("/api/*", createServiceAuth({ sessions: scenario.lookup !== undefined }));
      app.use("/api/*", createUserGuard(
        directory, { NODE_ENV: "development" },
        scenario.lookup ? { sessionUser: async () => scenario.lookup! } : null,
        () => ["10.1.2.3"],
      ));
      app.route("/", createTaskCountRoutes(async () => { reads += 1; return {}; }));
      // A list read under precisely the same middleware, for policy parity.
      app.get("/api/tasks/tasks", (c) => c.json({ tasks: [], total: 0 }));
      for (const path of ["/api/tasks/counts", "/api/tasks/tasks"]) {
        assert.equal((await app.request(path, { headers: scenario.headers })).status, scenario.expected, path);
      }
      assert.equal(reads, scenario.expected === 200 ? 1 : 0);
    }
  } finally {
    if (previous === undefined) delete process.env.BAWTHUB_SERVICE_TOKEN;
    else process.env.BAWTHUB_SERVICE_TOKEN = previous;
  }
});

test("production composition mounts counts after task-read authorization and before CRUD", () => {
  const source = readFileSync(new URL("../app.ts", import.meta.url), "utf8");
  const guard = source.indexOf('for (const guard of callerGuards) app.use("/api/*", guard)');
  const counts = source.indexOf('app.route("/", taskCountRoutes)');
  const tasks = source.indexOf('app.route("/", taskRoutes)');
  assert.ok(guard >= 0 && counts > guard && tasks > counts);
});

test("TASK-3180: /api/tasks/blocked-count serves the stamped read uncached, 503 when it fails", async () => {
  const ok = createTaskCountRoutes(async () => ({}), async () => ({ count: 2, at: 1700 }));
  const res = await ok.request("/api/tasks/blocked-count");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { count: 2, at: 1700 });
  const bad = createTaskCountRoutes(async () => ({}), async () => null);
  assert.equal((await bad.request("/api/tasks/blocked-count")).status, 503);
});
