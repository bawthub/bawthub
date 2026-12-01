import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { proxyRoutes } from "./proxy";

const app = new Hono();
app.route("/", proxyRoutes);

test("jobs PATCH forwards every field and passes validation errors unchanged", async (t) => {
  const payload = { enabled: false, interval_minutes: 20, parameters: { idle_minutes_gt: 30, protected_bot_ids: [] }, unknown: null };
  const detail = [{ loc: ["body", "unknown"], msg: "Extra inputs are not permitted", type: "extra_forbidden" }];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, options?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ status: "ok" });
    calls++;
    assert.equal(url.pathname, "/v1/jobs/job-id");
    assert.equal(options?.method, "PATCH");
    assert.equal(new Headers(options?.headers).get("content-type"), "application/json");
    assert.deepEqual(JSON.parse(String(options?.body)), payload);
    return Response.json({ detail }, { status: 422 });
  });
  const response = await app.request("/api/llm/jobs/job-id", {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), { detail });
  assert.equal(calls, 1);
});

test("run history forwards include_result and preserves effective result parameters", async (t) => {
  const result = { runs: [{ id: "run-id", result: { parameters: { idle_minutes_gt: 15 } } }] };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, options?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ status: "ok" });
    assert.equal(options?.method, "GET");
    assert.equal(url.pathname, "/v1/jobs/runs");
    assert.equal(url.searchParams.get("include_result"), "true");
    assert.equal(url.searchParams.get("job_id"), "job-id");
    return Response.json(result);
  });
  const response = await app.request("/api/llm/jobs/runs?job_id=job-id&limit=10&include_result=true");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), result);
});
