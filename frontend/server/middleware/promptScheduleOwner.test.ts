import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { createUserGuard } from "../lib/identity/userGuard";
import { userDirectory } from "../lib/identity/userDirectory";
import { authMiddleware } from "./auth";
import { proxyRoutes } from "./proxy";

// These cases exercise the forwarded-identity path, which is only believed
// behind a trusted identity proxy (TASK-1337). Read per request.
process.env.BAWTHUB_IDENTITY_HEADERS = "trusted";
process.env.BAWTHUB_IDENTITY_PROXY_SECRET = "p".repeat(40);
const PROXY = { "x-bawthub-proxy-secret": "p".repeat(40) };
/** The proxy naming a user by id rather than email. */
const ALICE_ID = { ...PROXY, "x-forwarded-email": "alice" };

const app = new Hono<AppEnv>();
app.use("*", authMiddleware);
// A private source: the TASK-1653 source gate is tested in userGuard.source.test.ts.
app.use("/api/*", createUserGuard(userDirectory, process.env, null, () => ["127.0.0.1"]));
app.route("/", proxyRoutes);

const userQuery = [{ name: "user", in: "query", schema: { type: "string" } }];
const objectBody = { content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" } } } } } };
const OPENAPI = {
  paths: {
    "/v1/prompt-schedules": { get: { parameters: userQuery }, post: { parameters: userQuery, requestBody: objectBody } },
    "/v1/prompt-schedules/{identifier}": {
      get: { parameters: userQuery }, patch: { parameters: userQuery, requestBody: objectBody }, delete: { parameters: userQuery },
    },
    "/v1/prompt-schedules/{identifier}/pause": { post: { parameters: userQuery } },
    "/v1/prompt-schedules/{identifier}/resume": { post: { parameters: userQuery } },
    "/v1/prompt-schedules/{identifier}/run-now": { post: { parameters: userQuery, requestBody: objectBody } },
    "/v1/prompt-schedules/{identifier}/runs": { get: { parameters: userQuery } },
    "/v1/prompt-schedules/{identifier}/runs/{run_id}/cancel": { post: { parameters: userQuery } },
    "/v1/history": { post: { requestBody: objectBody } },
  },
};

function mockBackend(t: TestContext) {
  const calls: Array<{ url: URL; options?: RequestInit }> = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL, options?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ ok: true });
    if (url.pathname === "/openapi.json") return Response.json(OPENAPI);
    if (url.pathname === "/v1/profiles" && url.searchParams.get("entity_type") === "user") {
      return Response.json({ profiles: [{ entity_type: "user", entity_id: "alice" }, { entity_type: "user", entity_id: "selected" }] });
    }
    if (url.pathname === "/v1/profiles/lookup") {
      return Response.json(url.searchParams.get("email")?.startsWith("missing")
        ? { found: false } : { found: true, entity_id: "alice" });
    }
    calls.push({ url, options });
    return Response.json({ ok: true });
  });
  return calls;
}

const ALICE = { ...PROXY, "x-forwarded-email": "alice@example.test", "content-type": "application/json" };

for (const [method, suffix] of [
  ["GET", ""], ["GET", "/schedule"], ["GET", "/schedule/runs"],
  ["POST", ""], ["PATCH", "/schedule"], ["POST", "/schedule/pause"],
  ["POST", "/schedule/resume"], ["POST", "/schedule/run-now"],
  ["POST", "/schedule/runs/run/cancel"], ["DELETE", "/schedule"],
]) {
  test(`${method} ${suffix || "list/create"} binds query and body to Hono identity`, async (t) => {
    const calls = mockBackend(t);
    const path = `/api/chat/proxy/v1/prompt-schedules${suffix}`;
    const withBody = (body: Record<string, unknown>) => (method === "GET" ? {} : { body: JSON.stringify(body) });

    // A foreign user anywhere — query or body — is refused before any upstream call.
    for (const [query, body] of [
      ["user=mallory&user=bob", {}], ["user=alice&user=bob", {}], ["user_id=bob", {}], ["", { user: "bob" }], ["", { userId: "bob" }],
    ] as const) {
      if (method === "GET" && Object.keys(body).length) continue;
      const refused = await app.request(`${path}?${query}`, { method, headers: ALICE, ...withBody(body) });
      assert.equal(refused.status, 403, `${query} ${JSON.stringify(body)}`);
    }
    assert.equal(calls.length, 0);

    // Matching or absent users are bound to the actor; owner aliases are stripped.
    const response = await app.request(`${path}?user_id=alice&owner_user_id=bob&limit=7`, {
      method, headers: ALICE,
      ...withBody({ user: "alice", userId: "alice", owner_user_id: "bob", name: "Keep", prompt: "{literal}" }),
    });
    assert.equal(response.status, 200);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].url.searchParams.getAll("user"), ["alice"]);
    assert.equal(calls[0].url.searchParams.has("user_id"), false);
    assert.equal(calls[0].url.searchParams.has("owner_user_id"), false);
    assert.equal(calls[0].url.searchParams.get("limit"), "7");
    if (method !== "GET") assert.deepEqual(JSON.parse(String(calls[0].options?.body)), { user: "alice", name: "Keep", prompt: "{literal}" });
  });
}

test("dev selected user and exact request body survive without identity headers", async (t) => {
  const calls = mockBackend(t);
  const body = JSON.stringify({ user: "selected", name: "Untouched" });
  const headers = { "x-bawthub-subject": "selected" };
  assert.equal((await app.request("/api/chat/proxy/v1/prompt-schedules?user=selected", { method: "POST", headers, body })).status, 200);
  assert.equal(calls[0].url.searchParams.get("user"), "selected");
  assert.equal(calls[0].options?.body, body);
});

test("without a validated selection a schedule request never forwards", async (t) => {
  const calls = mockBackend(t);
  for (const headers of [{}, { "x-bawthub-subject": "nobody" }] as Record<string, string>[]) {
    const response = await app.request("/api/chat/proxy/v1/prompt-schedules?user=selected", { headers });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("X-BawtHub-User-Required"), "1");
  }
  assert.equal(calls.length, 0);
});

test("unresolved authenticated identity fails closed instead of using selected user", async (t) => {
  const calls = mockBackend(t);
  for (const subject of [undefined, "selected"]) {
    const headers: Record<string, string> = { ...PROXY, "x-forwarded-email": "missing@example.test" };
    if (subject) headers["x-bawthub-subject"] = subject;
    const response = await app.request("/api/chat/proxy/v1/prompt-schedules", { headers });
    assert.equal(response.status, 401, `subject=${subject}`);
  }
  assert.equal(calls.length, 0);
});

test("a user id from the proxy and bodyless actions use canonical query without injecting fields", async (t) => {
  const calls = mockBackend(t);
  assert.equal((await app.request("/api/chat/proxy/v1/prompt-schedules/id/pause?user=victim", { method: "POST", headers: ALICE_ID, body: "{}" })).status, 403);
  assert.equal(calls.length, 0);
  await app.request("/api/chat/proxy/v1/prompt-schedules/id/pause", { method: "POST", headers: ALICE_ID, body: "{}" });
  assert.equal(calls[0].url.searchParams.get("user"), "alice");
  assert.equal(calls[0].options?.body, "{}");
});

test("malformed authenticated schedule bodies never forward", async (t) => {
  const calls = mockBackend(t);
  for (const body of ["{", "null", "[]", '"user=victim"']) {
    const response = await app.request("/api/chat/proxy/v1/prompt-schedules", { method: "POST", headers: ALICE_ID, body });
    assert.equal(response.status, 400);
  }
  assert.equal(calls.length, 0);
});

test("unrelated generic routes keep their body bytes and owner fields", async (t) => {
  const calls = mockBackend(t);
  const body = '{"user":"alice","owner_user_id":"kept"}';
  assert.equal((await app.request("/api/chat/proxy/v1/history", { method: "POST", headers: ALICE_ID, body })).status, 200);
  assert.equal(calls[0].options?.body, body);
  // A route llm-bawt doesn't declare is unknown, not proxied unbound.
  const unknown = await app.request("/api/chat/proxy/v1/prompt-schedules-other", { method: "POST", headers: ALICE_ID, body });
  assert.equal(unknown.status, 404);
  assert.equal(calls.length, 1);
});

test("equivalent existing proxy aliases and encoded schedule paths cannot bypass binding", async (t) => {
  const calls = mockBackend(t);
  const paths = ["/api/llm/prompt-schedules", "/api/chat/prompt-schedules", "/api/chat/proxy/v1/%70rompt-schedules"];
  for (const path of paths) {
    assert.equal((await app.request(`${path}?user=victim`, { headers: ALICE_ID })).status, 403, path);
  }
  assert.equal(calls.length, 0);
  for (const path of paths) await app.request(path, { headers: ALICE_ID });
  assert.equal(calls.length, 3);
  assert.ok(calls.every(({ url }) => url.searchParams.get("user") === "alice"));
});

test("sessions on: a signed-in user's schedules ignore an unresolved proxy email (TASK-1467)", async (t) => {
  const { createUserGuard } = await import("../lib/identity/userGuard");
  const { createAuthMiddleware } = await import("./auth");
  const sessionApp = new Hono<AppEnv>();
  sessionApp.use("*", createAuthMiddleware({ sessions: true }));
  sessionApp.use("/api/*", createUserGuard(
    { has: async () => false, size: async () => 0, list: async () => [], invalidate: () => {} },
    { NODE_ENV: "development" },
    { sessionUser: async () => ({ status: "user", user: { entityId: "session-owner", email: null, role: "admin" } }) },
  ));
  sessionApp.route("/", proxyRoutes);
  const calls = mockBackend(t);
  const response = await sessionApp.request("/api/chat/proxy/v1/prompt-schedules", { headers: { ...PROXY, "x-forwarded-email": "missing@example.test" } });
  assert.equal(response.status, 200);
  assert.equal(calls[0].url.searchParams.get("user"), "session-owner");
});
