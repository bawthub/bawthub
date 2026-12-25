import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { Hono } from "hono";
import { setRequestUser, setSignInStatus } from "../lib/identity/requestUser";
import { setServiceCaller } from "../lib/identity/serviceCaller";
import type { AppEnv } from "../lib/env";
import { routeGuard } from "../middleware/routeGuard";

// TASK-2264: role policy for the /api/v1/* voice proxy.

before(() => {
  process.env.BAWTHUB_VOICE_BACKEND_URL = "http://voice-backend:80";
});
after(() => {
  delete process.env.BAWTHUB_VOICE_BACKEND_URL;
});

type Who = "member" | "admin" | "service" | "sessions-off" | "no-user";

async function app(who: Who) {
  const { voiceProxyRoutes } = await import("./voice-proxy");
  const a = new Hono<AppEnv>();
  a.use("*", async (c, next) => {
    if (who === "member" || who === "admin") {
      setSignInStatus(c, "user");
      setRequestUser(c, { id: "alice", email: null, via: "session", role: who === "admin" ? "admin" : "user" });
    } else if (who === "service") {
      setSignInStatus(c, "none");
      setServiceCaller(c, { kind: "service", verified: true });
    } else if (who === "no-user") {
      setSignInStatus(c, "none");
    } else {
      setRequestUser(c, { id: "alice", email: null, via: "picker" });
    }
    await next();
  });
  a.use("/api/*", routeGuard);
  a.route("/", voiceProxyRoutes);
  return a;
}

async function call(who: Who, method: string, path: string) {
  const forwarded: string[] = [];
  const fetchMock = mock.method(globalThis, "fetch", async (request: Request) => {
    forwarded.push(request.url);
    return new Response("{}", { headers: { "content-type": "application/json" } });
  });
  try {
    const response = await (await app(who)).request(`http://dev.example${path}`, { method });
    return { status: response.status, forwarded };
  } finally {
    fetchMock.mock.restore();
  }
}

const OPERATOR = [
  ["POST", "/api/v1/internal/voice/park"],
  ["GET", "/api/v1/internal/voice/sessions"],
  ["POST", "/api/v1/tts/admin/restart"],
  ["GET", "/api/v1/tts/admin/capabilities"],
  ["DELETE", "/api/v1/memory/history?bot_id=x"],
  ["DELETE", "/api/v1/memory/history/m1?bot_id=x"],
  ["POST", "/api/v1/memory/forget"],
  ["POST", "/api/v1/memory/restore"],
  ["GET", "/api/v1/tts/x/../admin/capabilities"],
  ["GET", "/api/v1/%69nternal/voice/sessions"],
  ["POST", "/api/v1/internal%2Fvoice%2Fpark"],
  ["DELETE", "/api/v1/memory%2Fhistory?bot_id=x"],
  ["DELETE", "/api/v1/memory%2fhistory?bot_id=x"],
  ["GET", "/api/v1/tts%2Fadmin%2Fcapabilities"],
  ["DELETE", "/api/v1/memory%252Fhistory?bot_id=x"],
  ["GET", "/api/v1/memory%ZZ"],
  ["GET", "/api/v1/profiles?entity_type=bot&entity_type=user&entity_id=bob"],
  ["GET", "/api/v1/profiles/bob?entity_type=bot&entity_type=user"],
  ["GET", "/api/v1/profiles?entity_type=user&entity_id=alice&entity_id=bob"],
  ["GET", "/api/v1/memory/history?user_id=alice&user_id=bob"],
] as const;

test("a signed-in member is refused operator routes and memory writes", async () => {
  for (const [method, path] of OPERATOR) {
    const { status, forwarded } = await call("member", method, path);
    assert.equal(status, 403, `${method} ${path}`);
    assert.deepEqual(forwarded, [], `${method} ${path} must not reach the backend`);
  }
});

test("admins, service callers and sessions-off installs keep operator routes", async () => {
  for (const who of ["admin", "service", "sessions-off"] as const) {
    const { status, forwarded } = await call(who, "DELETE", "/api/v1/memory/history?bot_id=x&user_id=bob");
    assert.equal(status, 200, who);
    assert.deepEqual(forwarded, ["http://voice-backend/v1/memory/history?bot_id=x&user_id=bob"], who);
  }
});

test("member history reads are pinned to the caller's own user", async () => {
  const { status, forwarded } = await call("member", "GET", "/api/v1/memory/history?bot_id=x&user_id=bob");
  assert.equal(status, 200);
  assert.deepEqual(forwarded, ["http://voice-backend/v1/memory/history?bot_id=x&user_id=alice"]);
});

test("member memory reads are pinned now the backend scopes them (TASK-2279)", async () => {
  for (const method of ["GET", "HEAD"]) {
    for (const path of [
      "/v1/memory/stats?bot_id=x",
      "/v1/memory/preview/recent?bot_id=x&count=3",
      "/v1/memory/preview/minutes?bot_id=x&minutes=10",
      "/v1/memory%2Fstats?bot_id=x",
    ]) {
      const r = await call("member", method, `/api${path}&user_id=bob`);
      assert.equal(r.status, 200, `${method} ${path}`);
      const forwarded = new URL(r.forwarded[0]);
      assert.deepEqual(forwarded.searchParams.getAll("user_id"), ["alice"]);
      assert.equal(forwarded.searchParams.get("bot_id"), "x");
      for (const [key, value] of new URL(path, "http://fixture").searchParams) {
        assert.equal(forwarded.searchParams.get(key), value, key);
      }
    }
  }
});

test("member user-profile lists pin both type and entity ID", async () => {
  for (const method of ["GET", "HEAD"]) {
    for (const query of ["", "?entity_id=bob", "?entity_type=user&entity_id=bob", "?entity_type=USER"]) {
      const r = await call("member", method, `/api/v1/profiles${query}`);
      assert.equal(r.status, 200, `${method} ${query}`);
      const forwarded = new URL(r.forwarded[0]);
      assert.deepEqual(forwarded.searchParams.getAll("entity_type"), ["user"]);
      assert.deepEqual(forwarded.searchParams.getAll("entity_id"), ["alice"]);
    }
  }
});

test("unsupported memory and user-profile routes remain refused", async () => {
  for (const path of [
    "/api/v1/memory?bot_id=x",
    "/api/v1/memory/message?bot_id=x&message_id=foreign",
    "/api/v1/memory/preview/ignored?bot_id=x",
    "/api/v1/memory/stats/unknown?bot_id=x",
    "/api/v1/profiles?entity_type=unknown",
    "/api/v1/profiles/attribute?entity_type=user&entity_id=alice",
    "/api/v1/profiles/lookup?email=other%40example.com",
    "/api/v1/profiles/alice",
    "/api/v1/profiles/bob",
    "/api/v1/profiles%2Fbob",
  ]) {
    const r = await call("member", "GET", path);
    assert.equal(r.status, 403, path);
    assert.deepEqual(r.forwarded, [], path);
  }
});

test("profile writes never become member reads through a type selector", async () => {
  for (const method of ["POST", "PATCH", "DELETE"]) {
    const r = await call("member", method, "/api/v1/profiles?entity_type=bot&entity_id=x");
    assert.equal(r.status, 403, method);
    assert.deepEqual(r.forwarded, []);
  }
});

test("new scoped reads still reject duplicate selectors before forwarding", async () => {
  for (const path of [
    "/api/v1/memory/stats?user_id=alice&user_id=bob",
    "/api/v1/memory/preview/recent?bot_id=a&bot_id=b",
    "/api/v1/profiles?entity_type=user&entity_type=bot",
    "/api/v1/profiles?entity_id=alice&entity_id=bob",
  ]) {
    const r = await call("member", "GET", path);
    assert.equal(r.status, 403, path);
    assert.deepEqual(r.forwarded, []);
  }
});

test("the downstream scoped handler returns only the member's rows", async () => {
  const rows = [{ owner: "alice", id: "own" }, { owner: "bob", id: "foreign" }];
  const fetchMock = mock.method(globalThis, "fetch", async (request: Request) => {
    const url = new URL(request.url);
    // Mirror the backend's ownership contract, not the proxy's expectations.
    // Missing filters deliberately return both users, so a pinning regression
    // exposes the foreign row/count instead of silently passing this test.
    const owner = url.searchParams.get(url.pathname === "/v1/profiles" ? "entity_id" : "user_id");
    const selected = rows.filter((row) => !owner || row.owner === owner);
    const data = url.pathname === "/v1/memory/stats"
      ? { messages: { total_count: selected.length } }
      : url.pathname === "/v1/profiles"
        ? { profiles: selected.map((row) => ({ entity_type: "user", entity_id: row.owner })), total_count: selected.length }
        : { results: selected };
    return Response.json(data);
  });
  try {
    const member = await app("member");
    for (const path of [
      "/memory/history", "/memory/preview/recent", "/memory/preview/minutes?minutes=10",
    ]) {
      const separator = path.includes("?") ? "&" : "?";
      const response = await member.request(`http://dev.example/api/v1${path}${separator}user_id=bob`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { results: [rows[0]] });
    }
    const stats = await member.request("http://dev.example/api/v1/memory/stats?user_id=bob");
    assert.equal(stats.status, 200);
    assert.deepEqual(await stats.json(), { messages: { total_count: 1 } });
    const profiles = await member.request("http://dev.example/api/v1/profiles?entity_type=user&entity_id=bob");
    assert.equal(profiles.status, 200);
    assert.deepEqual(await profiles.json(), { profiles: [{ entity_type: "user", entity_id: "alice" }], total_count: 1 });
  } finally {
    fetchMock.mock.restore();
  }
});

test("member bot-profile list and explicitly typed detail reads remain available", async () => {
  for (const path of ["/v1/profiles?entity_type=bot&entity_id=vex", "/v1/profiles/bot/vex?entity_type=bot"]) {
    const r = await call("member", "GET", `/api${path}`);
    assert.deepEqual(r.forwarded, [`http://voice-backend${path}`], path);
  }
});

test("ordinary voice routes are unchanged for members", async () => {
  const r = await call("member", "GET", "/api/v1/tts/providers?user_id=bob");
  assert.deepEqual(r.forwarded, ["http://voice-backend/v1/tts/providers?user_id=bob"]);
});

test("no resolved user gets no memory or profile access", async () => {
  for (const path of [
    "/api/v1/memory/history?user_id=bob",
    "/api/v1/memory/stats",
    "/api/v1/memory/preview/recent",
    "/api/v1/memory/preview/minutes?minutes=10",
    "/api/v1/profiles?entity_type=user&entity_id=bob",
  ]) {
    const r = await call("no-user", "GET", path);
    assert.equal(r.status, 401, path);
    assert.deepEqual(r.forwarded, []);
  }
});

test("the policy refuses before contacting the backend for WebSocket-style paths", async () => {
  const { voiceRoutePolicy } = await import("./voice-proxy");
  const member = { admin: false, user: "alice" };
  assert.equal(voiceRoutePolicy("/v1/memory", new URLSearchParams(), member), null);
  assert.equal(voiceRoutePolicy("/v1/realtime", new URLSearchParams("bot_id=x"), member)?.toString(), "bot_id=x");
});

test("per-user voice sockets are pinned to the signed-in caller (TASK-2373)", async () => {
  const { voiceRoutePolicy } = await import("./voice-proxy");
  type Caller = Parameters<typeof voiceRoutePolicy>[2];
  const member = { admin: false, user: "alice" };
  const turns = (q: string, who: Caller = member) => voiceRoutePolicy("/v1/tts/chat/turns", new URLSearchParams(q), who)?.toString();
  assert.equal(turns("bot_id=b&user_id=alice&voice=v"), "bot_id=b&user_id=alice&voice=v");
  // A different user is rewritten, which the upgrade gate refuses as a change.
  assert.equal(turns("bot_id=b&user_id=bob"), "bot_id=b&user_id=alice");
  assert.equal(turns("bot_id=b", { admin: false, user: null }), undefined);
  assert.equal(voiceRoutePolicy("/v1/realtime", new URLSearchParams(), { admin: false, user: null }), null);
  assert.equal(turns("user_id=bob", { admin: true, user: null }), "user_id=bob");
  // TASK-3794: a call window joins only its own user's computer.
  const windows = (q: string, who: Caller = member) => voiceRoutePolicy("/v1/calls/windows", new URLSearchParams(q), who)?.toString();
  assert.equal(windows("user_id=alice&stage=1"), "user_id=alice&stage=1");
  assert.equal(windows("user_id=bob"), "user_id=alice");
  assert.equal(windows("", { admin: false, user: null }), undefined);
});

// TASK-2664: owner cloning setup rides the admin-only /api/v1 voice prefix.
test("cloning setup routes are admin-only through /api/v1", async () => {
  for (const [method, path] of [
    ["GET", "/api/v1/tts/admin/pocket/cloning"],
    ["POST", "/api/v1/tts/admin/pocket/cloning/token"],
    ["DELETE", "/api/v1/tts/admin/pocket/cloning/token"],
    ["POST", "/api/v1/tts/admin/pocket/cloning/preview"],
  ] as const) {
    // Without sign-in sessions the single operator is the owner.
    for (const who of ["admin", "service", "sessions-off"] as const) {
      const allowed = await call(who, method, path);
      assert.equal(allowed.status, 200, `${who} ${path}`);
      assert.deepEqual(allowed.forwarded, [`http://voice-backend${path.slice(4)}`]);
    }
    for (const who of ["member", "no-user"] as const) {
      const denied = await call(who, method, path);
      assert.equal(denied.status, who === "member" ? 403 : 401, `${who} ${path}`);
      assert.deepEqual(denied.forwarded, []);
    }
  }
});
