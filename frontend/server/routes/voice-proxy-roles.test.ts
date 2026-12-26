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
  ["DELETE", "/api/v1/tts/admin/restart?bot_id=x"],
  ["GET", "/api/v1/tts/x/../admin/capabilities"],
  ["GET", "/api/v1/%69nternal/voice/sessions"],
  ["POST", "/api/v1/internal%2Fvoice%2Fpark"],
  ["DELETE", "/api/v1/tts%2Fadmin%2Frestart"],
  ["DELETE", "/api/v1/tts%2fadmin%2frestart"],
  ["GET", "/api/v1/tts%2Fadmin%2Fcapabilities"],
  ["DELETE", "/api/v1/tts%252Fadmin%252Frestart"],
  ["GET", "/api/v1/tts%ZZ"],
] as const;

test("a signed-in member is refused operator routes", async () => {
  for (const [method, path] of OPERATOR) {
    const { status, forwarded } = await call("member", method, path);
    assert.equal(status, 403, `${method} ${path}`);
    assert.deepEqual(forwarded, [], `${method} ${path} must not reach the backend`);
  }
});

test("admins, service callers and sessions-off installs keep operator routes", async () => {
  for (const who of ["admin", "service", "sessions-off"] as const) {
    const { status, forwarded } = await call(who, "DELETE", "/api/v1/tts/admin/restart?bot_id=x&user_id=bob");
    assert.equal(status, 200, who);
    assert.deepEqual(forwarded, ["http://voice-backend/v1/tts/admin/restart?bot_id=x&user_id=bob"], who);
  }
});

test("ordinary voice routes are unchanged for members", async () => {
  const r = await call("member", "GET", "/api/v1/tts/providers?user_id=bob");
  assert.deepEqual(r.forwarded, ["http://voice-backend/v1/tts/providers?user_id=bob"]);
});

test("the policy refuses before contacting the backend for WebSocket-style paths", async () => {
  const { voiceRoutePolicy } = await import("./voice-proxy");
  const member = { admin: false, user: "alice" };
  assert.equal(voiceRoutePolicy("/v1%252Frealtime", new URLSearchParams(), member), null);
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
