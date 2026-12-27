/**
 * TASK-1337 end-to-end through the generic proxy: the exact bytes that reach
 * llm-bawt, using the live-schema contract singleton (fed by a fetch mock).
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser, setSignInStatus, type UserVia } from "../lib/identity/requestUser";
import { withToken } from "../lib/auth/serviceTokenFixture";
import { proxyRoutes } from "./proxy";

const json = (schema: unknown) => ({ content: { "application/json": { schema } } });
const OPENAPI = {
  components: {
    schemas: {
      BindingBody: { type: "object", properties: { room_token: {}, user_id: {} }, additionalProperties: false },
      ItemPatch: { type: "object", properties: { text: {} }, additionalProperties: false },
    },
  },
  paths: {
    "/v1/integrations/nextcloud-talk/bindings/{bot_id}/bootstrap": { post: { parameters: [{ name: "bot_id", in: "path", required: true }], requestBody: json({ $ref: "#/components/schemas/BindingBody" }) } },
    "/v1/working-memory/{bot_id}/{user_id}/{item_id}": {
      patch: {
        parameters: ["bot_id", "user_id", "item_id"].map((name) => ({ name, in: "path", required: true })),
        requestBody: json({ $ref: "#/components/schemas/ItemPatch" }),
      },
    },
    "/v1/setup/first-bot": { post: { parameters: [{ name: "user_id", in: "query" }] } },
    "/v1/setup/bot-presets": { post: { parameters: [{ name: "user_id", in: "query" }] } },
    "/v1/turn-logs": { get: { parameters: [{ name: "user_id", in: "query" }, { name: "active_only", in: "query" }] } },
    "/v1/history": { get: { parameters: [{ name: "user_id", in: "query" }] } },
    "/v1/integrations": { get: {} },
    "/v1/turn-logs/{turn_id}": { get: { parameters: [{ name: "turn_id", in: "path", required: true }] } },
    "/v1/turn-logs/{turn_id}/response": {
      get: { parameters: [{ name: "user_id", in: "query", required: true }, { name: "bot_id", in: "query", required: true }] },
    },
  },
};

const app = new Hono<AppEnv>();
app.use("*", async (c, next) => { setRequestUser(c, { id: "alice", email: null, via: "picker" }); await next(); });
app.route("/", proxyRoutes);

function mockBackend(t: TestContext, result: () => Response = () => Response.json({ ok: true })) {
  const calls: Array<{ url: URL; options?: RequestInit }> = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL, options?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ ok: true });
    if (url.pathname === "/openapi.json") return Response.json(OPENAPI);
    calls.push({ url, options });
    return result();
  });
  return calls;
}

const origin = "https://dev.bawthub.com";

test("integration binding is bound before the integration proxy and forwards the bound bytes", async (t) => {
  withToken(t);
  const calls = mockBackend(t);
  const headers = { host: "dev.bawthub.com", origin, "content-type": "application/json" };
  const refused = await app.request(`${origin}/api/chat/proxy/v1/integrations/nextcloud-talk/bindings/byte/bootstrap`, {
    method: "POST", headers, body: '{"room_token":"r","user_id":"operator"}',
  });
  assert.equal(refused.status, 403);
  assert.equal(calls.length, 0);

  const response = await app.request(`${origin}/api/chat/proxy/v1/integrations/nextcloud-talk/bindings/byte/bootstrap`, {
    method: "POST", headers, body: '{"room_token":"r"}',
  });
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, "/v1/integrations/nextcloud-talk/bindings/byte/bootstrap");
  assert.equal(calls[0].options?.redirect, "manual", "still the integration proxy");
  assert.equal(calls[0].options?.body, '{"room_token":"r","user_id":"alice"}');
});

test("working-memory PATCH: foreign path user refused; strict body forwarded byte-identical", async (t) => {
  const calls = mockBackend(t);
  const body = '{"text":  "spacing kept"}';
  const init = { method: "PATCH", headers: { "content-type": "application/json" }, body };
  assert.equal((await app.request("/api/llm/working-memory/byte/operator/item-1", init)).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await app.request("/api/llm/working-memory/byte/alice/item-1", init)).status, 200);
  assert.equal(calls[0].url.pathname, "/v1/working-memory/byte/alice/item-1");
  assert.equal(calls[0].options?.body, body);
});

test("first-chat audience is bound or stripped, never a caller's unbound query", async (t) => {
  const calls = mockBackend(t);
  const unbound = new Hono<AppEnv>();
  unbound.route("/", proxyRoutes);
  const init = { method: "POST", headers: { "content-type": "application/json" }, body: '{"first_job":{"topic":null}}' };
  for (const route of ["first-bot", "bot-presets"]) {
    const path = `/api/chat/proxy/v1/setup/${route}`;
    const before = calls.length;
    assert.equal((await app.request(`${path}?user_id=other`, init)).status, 403);
    assert.equal(calls.length, before);
    await app.request(path, init);
    assert.equal(calls[before].url.searchParams.get("user_id"), "alice");
    await unbound.request(`${path}?user_id=other&user=other&userId=other`, init);
    assert.equal(calls[before + 1].url.search, "");
  }
});

test("query-scoped reads get the request user and keep other params", async (t) => {
  const calls = mockBackend(t);
  assert.equal((await app.request("/api/chat/proxy/v1/turn-logs?userId=operator")).status, 403, "camelCase alias is checked too");
  await app.request("/api/chat/proxy/v1/turn-logs?active_only=true");
  assert.equal(calls[0].url.pathname + calls[0].url.search, "/v1/turn-logs?active_only=true&user_id=alice");
});

test("llm-bawt is told only a signed-in person, never a pick, a bot or a client's header", async (t) => {
  const calls = mockBackend(t);
  const expected = { session: "alice", proxy: "alice", picker: null, bot: null, none: null };
  for (const [via, named] of Object.entries(expected)) {
    const caller = new Hono<AppEnv>();
    caller.use("*", async (c, next) => {
      if (via !== "none") setRequestUser(c, { id: "alice", email: null, via: via as UserVia });
      await next();
    });
    caller.route("/", proxyRoutes);
    for (const path of ["history", "turn-logs/turn"]) {
      await caller.request(`/api/chat/proxy/v1/${path}`, { headers: { "X-BawtHub-User": "operator" } });
      assert.equal(new Headers(calls.at(-1)?.options?.headers).get("X-BawtHub-User"), named, `${via} ${path}`);
    }
  }
  assert.equal(calls.length, 10);
});

test("llm-bawt is told a signed-in person is an admin only when they are", async (t) => {
  const calls = mockBackend(t);
  for (const [role, via, told] of [["admin", "session", "1"], ["user", "session", null], ["admin", "bot", null]] as const) {
    const caller = new Hono<AppEnv>();
    caller.use("*", async (c, next) => {
      setSignInStatus(c, "user");
      setRequestUser(c, { id: "alice", email: null, via, role });
      await next();
    });
    caller.route("/", proxyRoutes);
    await caller.request("/api/chat/proxy/v1/turn-logs/turn", { headers: { "X-BawtHub-Admin": "1" } });
    assert.equal(new Headers(calls.at(-1)?.options?.headers).get("X-BawtHub-Admin"), told, `${role} ${via}`);
  }
  assert.equal(calls.length, 3);
});

test("the integrations proxy names the person too, and drops a client's own header", async (t) => {
  const calls = mockBackend(t);
  for (const [role, via, user, admin] of [
    ["admin", "session", "alice", "1"], ["user", "session", "alice", null], ["user", "bot", null, null],
  ] as const) {
    const caller = new Hono<AppEnv>();
    caller.use("*", async (c, next) => {
      setSignInStatus(c, "user");
      setRequestUser(c, { id: "alice", email: null, via, role });
      await next();
    });
    caller.route("/", proxyRoutes);
    await caller.request("/api/chat/proxy/v1/integrations", { headers: { "X-BawtHub-User": "operator", "X-BawtHub-Admin": "1" } });
    const sent = new Headers(calls.at(-1)?.options?.headers);
    assert.deepEqual([sent.get("X-BawtHub-User"), sent.get("X-BawtHub-Admin")], [user, admin], `${role} ${via}`);
  }
  assert.equal(calls.length, 3);
});

test("turn response projection binds identity, forwards raw JSON, and disables caching", async (t) => {
  const body = { id: "turn", response: "  raw response\n", status: "streaming", ended_at: null };
  const calls = mockBackend(t, () => Response.json(body));
  const response = await app.request("/api/chat/turn-logs/turn/response?botId=byte");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), body);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, "/v1/turn-logs/turn/response");
  assert.equal(calls[0].url.searchParams.get("bot_id"), "byte");
  assert.equal(calls[0].url.searchParams.get("user_id"), "alice");
  assert.equal(calls[0].options?.cache, "no-store");
});

test("turn response projection rejects another user before any upstream read", async (t) => {
  const calls = mockBackend(t);
  const response = await app.request("/api/chat/turn-logs/turn/response?bot_id=byte&userId=operator");
  assert.equal(response.status, 403);
  assert.equal(calls.length, 0);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("turn response projection preserves upstream misses and transport errors without caching", async (t) => {
  const calls = mockBackend(t, () => new Response("not found", {
    status: 404,
    headers: { "Cache-Control": "public, max-age=600" },
  }));
  const missing = await app.request("/api/chat/turn-logs/missing/response?bot_id=byte");
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), "not found");
  assert.equal(missing.headers.get("cache-control"), "no-store");
  assert.equal(calls.length, 1);
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  const failed = await app.request("/api/chat/turn-logs/missing/response?bot_id=byte");
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get("cache-control"), "no-store");
});

test("profile writes cannot turn the requesting person into a service", async (t) => {
  const calls = mockBackend(t);
  const init = { method: "PATCH", headers: { "content-type": "application/json" }, body: '{"is_service":true}' };
  for (const path of [
    "/api/llm/profiles/user/alice",
    "/api/chat/proxy/v1/profiles/user/alice",
    "/api/chat/profiles/user/%61lice",
    "/api/llm/profiles/USER/ALICE/",
    "/api/chat/profiles/user/%20alice%20",
    // The settings page's single-segment route (TASK-2209).
    "/api/llm/profiles/alice",
    "/api/llm/profiles/alice?entity_type=user",
    "/api/llm/profiles/ALICE?entity_type=USER",
  ]) assert.equal((await app.request(path, init)).status, 409, path);
  assert.equal(calls.length, 0);
  assert.equal((await app.request("/api/llm/profiles/user/automation", init)).status, 200);
  assert.equal((await app.request("/api/llm/profiles/automation?entity_type=user", init)).status, 200);
  assert.equal((await app.request("/api/llm/profiles/alice?entity_type=bot", init)).status, 200);
  assert.equal((await app.request("/api/llm/profiles/user/alice", { ...init, body: '{"display_name":"Alice"}' })).status, 200);
});
