import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { registerTaskHomeRoutes } from "./task-home";

test("home route bounds the digest and never caches task state", async () => {
  const calls: unknown[][] = [];
  const app = new Hono<AppEnv>();
  registerTaskHomeRoutes(app, async (limit) => {
    calls.push([limit]);
    return { counts: { doing: 0, "needs-you": 0, blocked: 0 }, tasks: [] };
  });
  for (const query of ["limit=0", "limit=6", "limit=1.5", "limit=bad", "limit="]) {
    assert.equal((await app.request(`/api/tasks/home?${query}`)).status, 400, query);
  }
  assert.equal(calls.length, 0);
  const response = await app.request("/api/tasks/home");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(calls[0], [3]);
  await app.request("/api/tasks/home?limit=5");
  assert.deepEqual(calls[1], [5]);
});
