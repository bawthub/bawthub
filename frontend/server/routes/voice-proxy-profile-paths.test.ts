import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { Hono } from "hono";
import { setRequestUser, setSignInStatus } from "../lib/identity/requestUser";
import type { AppEnv } from "../lib/env";

before(() => { process.env.BAWTHUB_VOICE_BACKEND_URL = "http://voice-backend:80"; });
after(() => { delete process.env.BAWTHUB_VOICE_BACKEND_URL; });

const member = { admin: false, user: "alice" };
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
// Static routes must be classified before an arbitrary one-segment profile ID.
const UNSAFE_PATHS = [
  "/v1/profiles/bob",
  "/v1/profiles/alice",
  "/v1/profiles/user/bob",
  "/v1/profiles/USER/bob",
  "/v1/profiles/user/alice",
  "/v1/profiles/attribute",
  "/v1/profiles/attribute/attr-bob",
  "/v1/profiles/lookup",
  "/v1/profiles/bot/bob/extra",
  "/v1/profiles/unknown/bob",
  "/v1/profiles/bot/",
  "/v1/profiles%2Fuser%2Fbob",
  "/v1/profiles/%61ttribute",
  "/v1/profiles/%6cookup",
];

test("every ambiguous, user, attribute and lookup profile path refuses every member method", async () => {
  const { voiceRoutePolicy } = await import("./voice-proxy");
  for (const path of UNSAFE_PATHS) {
    for (const method of METHODS) {
      assert.equal(
        voiceRoutePolicy(method, path, new URLSearchParams("entity_type=bot&entity_id=alice"), member),
        null, `${method} ${path}`,
      );
    }
  }
});

test("bot list and explicitly typed details allow reads only and canonicalize type", async () => {
  const { voiceRoutePolicy } = await import("./voice-proxy");
  for (const path of ["/v1/profiles", "/v1/profiles/bot/bob", "/v1/profiles/BOT/bob", "/v1/profiles%2Fbot%2Fbob"]) {
    for (const method of METHODS) {
      const result = voiceRoutePolicy(method, path, new URLSearchParams("entity_type=BoT&entity_id=bob"), member);
      if (method === "GET" || method === "HEAD") {
        assert.ok(result, `${method} ${path}`);
        assert.equal(result.get("entity_type"), "bot");
      } else {
        assert.equal(result, null, `${method} ${path}`);
      }
    }
  }
  assert.equal(voiceRoutePolicy("GET", "/v1/profiles/bot/bob", new URLSearchParams("entity_type=user"), member), null);
  assert.equal(voiceRoutePolicy("GET", "/v1/profiles/bot/bob", new URLSearchParams("entity_type=unknown"), member), null);
  assert.equal(voiceRoutePolicy("GET", "/v1/profiles/bot/bob", new URLSearchParams("entity_type=bot&entity_type=user"), member), null);
  assert.equal(voiceRoutePolicy("GET", "/v1/profiles/bot%252Fbob", new URLSearchParams("entity_type=bot"), member), null);
  assert.equal(voiceRoutePolicy("GET", "/v1/profiles/bot/bob", new URLSearchParams(), member)?.get("entity_type"), "bot");
});

test("the exact user list still pins self, while privileged policy is unchanged on every route and method", async () => {
  const { voiceRoutePolicy } = await import("./voice-proxy");
  const search = new URLSearchParams("entity_type=user&entity_id=bob");
  const scoped = voiceRoutePolicy("GET", "/v1/profiles", search, member);
  assert.equal(scoped?.get("entity_id"), "alice");
  assert.equal(scoped?.get("entity_type"), "user");
  for (const path of ["/v1/profiles", "/v1/profiles/bot/bob", ...UNSAFE_PATHS]) {
    for (const method of METHODS) {
      assert.equal(voiceRoutePolicy(method, path, search, { admin: true, user: "operator" }), search);
    }
  }
});

test("a spoofed bot selector cannot return an auto-detected foreign user with the same ID", async () => {
  const { voiceProxyRoutes } = await import("./voice-proxy");
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setSignInStatus(c, "user");
    setRequestUser(c, { id: "alice", email: null, via: "session", role: "user" });
    await next();
  });
  app.route("/", voiceProxyRoutes);
  const forwarded: string[] = [];
  const fetchMock = mock.method(globalThis, "fetch", async (request: Request) => {
    const url = new URL(request.url);
    forwarded.push(url.pathname);
    // The backend's generic path selects a user before a bot with the same ID,
    // independently of the query. Explicitly typed bot routes select the bot.
    return Response.json(url.pathname === "/v1/profiles/bot/bob"
      ? { entity_type: "bot", entity_id: "bob" }
      : { entity_type: "user", entity_id: "bob", attributes: ["foreign-private"] });
  });
  try {
    for (const path of ["/profiles/bob", "/profiles/user/bob", "/profiles/attribute", "/profiles/lookup"]) {
      const response = await app.request(`http://dev.example/api/v1${path}?entity_type=bot&entity_id=alice`);
      assert.equal(response.status, 403, path);
    }
    assert.deepEqual(forwarded, []);
    const response = await app.request("http://dev.example/api/v1/profiles/bot/bob");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { entity_type: "bot", entity_id: "bob" });
    assert.deepEqual(forwarded, ["/v1/profiles/bot/bob"]);
  } finally {
    fetchMock.mock.restore();
  }
});
