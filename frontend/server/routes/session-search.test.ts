import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { createSessionReadRoutes } from "./session-search";

/** `user` is what userGuard resolved; it defaults to a non-anonymous actor. */
function fixture(identity = "_anonymous", status = 200, user: string | null = identity === "_anonymous" ? null : identity) {
  const requests: { url: URL; init?: RequestInit }[] = [];
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    if (user) setRequestUser(c, { id: user, email: null, via: identity === "_anonymous" ? "picker" : "proxy" });
    await next();
  });
  app.route("/", createSessionReadRoutes({ baseUrl: async () => "http://upstream", fetch: async (url, init) => {
    requests.push({ url: new URL(String(url)), init });
    return Response.json({ sessions: [], total_count: 0 }, { status });
  } }));
  return { app, requests };
}

test("conflicting user hints are refused before any upstream read", async () => {
  for (const query of ["user=bob", "user_id=bob", "user=alice&user=bob"]) {
    const { app, requests } = fixture("alice");
    assert.equal((await app.request(`/api/chat/sessions/search?${query}`)).status, 403, query);
    assert.equal(requests.length, 0);
  }
});

test("request user scopes the read; matching hints and unknown parameters are dropped", async () => {
  const { app, requests } = fixture("alice");
  const result = await app.request("/api/chat/sessions/search?user=alice&user_id=alice&query=hello&include_deleted=true&limit=6&offset=12");
  assert.equal(result.status, 200);
  assert.equal(requests[0].url.searchParams.get("user"), "alice");
  assert.equal(requests[0].url.searchParams.get("offset"), "12");
  assert.equal(requests[0].url.searchParams.has("user_id"), false);
  assert.equal(requests[0].url.searchParams.has("include_deleted"), false);
  assert.equal(result.headers.get("cache-control"), "private, no-store");
  assert.equal(requests[0].init?.method, undefined);
  assert.ok(requests[0].init?.signal);
});

test("LAN identity is explicit, never an implicit default or a bare query hint", async () => {
  const anonymous = fixture();
  assert.equal((await anonymous.app.request("/api/chat/sessions/search")).status, 401);
  assert.equal((await anonymous.app.request("/api/chat/sessions/search?user=alice")).status, 401);
  assert.equal(anonymous.requests.length, 0);
  const selected = fixture("_anonymous", 200, "alice");
  assert.equal((await selected.app.request("/api/chat/sessions/search")).status, 200);
  assert.equal(selected.requests[0].url.searchParams.get("user"), "alice");
});

test("both details routes bind identity, retain pagination and require bot", async () => {
  for (const suffix of ["session-id/details", "by-message/message-id/details"]) {
    const { app, requests } = fixture("alice");
    assert.equal((await app.request(`/api/chat/sessions/${suffix}`)).status, 400);
    assert.equal((await app.request(`/api/chat/sessions/${suffix}?user=bob&bot_id=sample`)).status, 403);
    assert.equal(requests.length, 0);
    assert.equal((await app.request(`/api/chat/sessions/${suffix}?bot_id=sample&limit=50&offset=100`)).status, 200);
    assert.equal(requests[0].url.pathname, `/v1/sessions/${suffix}`);
    assert.equal(requests[0].url.searchParams.get("user"), "alice");
    assert.equal(requests[0].url.searchParams.get("limit"), "50");
    assert.equal(requests[0].url.searchParams.get("offset"), "100");
  }
});

test("gone/failed reads remain errors instead of empty successful searches", async () => {
  for (const status of [404, 410, 503]) {
    const { app } = fixture("alice", status);
    assert.equal((await app.request("/api/chat/sessions/search")).status, status === 503 ? 502 : status);
  }
});

test("router exposes no session mutations", async () => {
  const { app, requests } = fixture("alice");
  assert.equal((await app.request("/api/chat/sessions/search", { method: "POST" })).status, 404);
  assert.equal(requests.length, 0);
});
