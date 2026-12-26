import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { authMiddleware } from "../../middleware/auth";
import { createServiceAuth } from "../../middleware/serviceAuth";
import { requestUser, requestUserIsAdmin, setProxyIdentity, signInStatus, verifiedUser } from "./requestUser";
import { createUserGuard, isAlwaysPublic, isBootstrapRoute, withEnrollStatus } from "./userGuard";
import { UserDirectoryUnavailable, type UserDirectory } from "./userDirectory";

/** A private (LAN) request source; the gate itself is tested in userGuard.source.test.ts. */
const LAN = () => ["10.1.2.3"];

function fakeDirectory(initial: string[] | "down") {
  let users = initial;
  const calls = { has: [] as string[], invalidations: 0 };
  const directory: UserDirectory = {
    async has(id) {
      calls.has.push(id);
      if (users === "down") throw new UserDirectoryUnavailable("down");
      return users.includes(id);
    },
    async size() {
      if (users === "down") throw new UserDirectoryUnavailable("down");
      return users.length;
    },
    async list() {
      if (users === "down") throw new UserDirectoryUnavailable("down");
      return [...users];
    },
    invalidate() { calls.invalidations += 1; },
  };
  return { directory, calls, set: (next: string[] | "down") => { users = next; } };
}

/** An app with the guard and an echo route that reports whose request it is. */
function appWith(directory: UserDirectory, env: NodeJS.ProcessEnv = {}, actor = "_anonymous") {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    const entityId = actor === "_anonymous" ? null : actor;
    setProxyIdentity(c, { entityId, email: null, presented: !!entityId });
    await next();
  });
  app.use("/api/*", createUserGuard(directory, env, null, LAN));
  app.all("/api/*", (c) => c.json({ user: requestUser(c) }));
  return app;
}

const route = (method: string, url: string) => {
  const parsed = new URL(url, "http://x");
  return { method, path: parsed.pathname, query: parsed.searchParams };
};

test("public routes are exactly the pre-pick set", () => {
  for (const [m, u] of [
    ["GET", "/api/chat/auth"], ["GET", "/api/chat/proxy/v1/profiles?entity_type=user"], ["GET", "/api/health"],
    ["POST", "/api/clog"], ["GET", "/api/v1/tts/providers"],
  ]) assert.equal(isAlwaysPublic(route(m, u)), true, `${m} ${u}`);
  for (const [m, u] of [
    ["POST", "/api/chat/auth"], ["GET", "/api/chat/proxy/v1/profiles"], ["GET", "/api/chat/proxy/v1/profiles?entity_type=bot"],
    ["GET", "/api/chat/proxy/v1/profiles?entity_type=user&entity_type=bot"], ["GET", "/api/chat/proxy/v1/profiles?entity_type=user&user=x"],
    ["GET", "/api/healthz"], ["GET", "/api/health/deep"], ["GET", "/api/clog"], ["GET", "/api/chat/bots"],
  ]) assert.equal(isAlwaysPublic(route(m, u)), false, `${m} ${u}`);
});

test("bootstrap routes are first-run setup only", () => {
  for (const [m, u] of [
    ["GET", "/api/chat/bots"], ["GET", "/api/chat/proxy/v1/setup/first-bot"], ["POST", "/api/chat/proxy/v1/setup/first-bot"],
    ["GET", "/api/chat/proxy/v1/setup/agent-runtime"], ["POST", "/api/chat/proxy/v1/setup/seed"], ["PATCH", "/api/chat/proxy/v1/profiles/user/alice"],
    ["GET", "/api/chat/proxy/v1/setup/connection"], ["POST", "/api/chat/proxy/v1/setup/connection"],
    ["DELETE", "/api/chat/proxy/v1/setup/connection/check"],
  ]) assert.equal(isBootstrapRoute(route(m, u)), true, `${m} ${u}`);
  for (const [m, u] of [
    ["POST", "/api/chat/bots"], ["PATCH", "/api/chat/proxy/v1/profiles/bot/alice"], ["PATCH", "/api/chat/proxy/v1/profiles/user/default"],
    ["PATCH", "/api/chat/proxy/v1/profiles/user/%E0"], ["DELETE", "/api/chat/proxy/v1/profiles/user/alice"], ["POST", "/api/chat/proxy/v1/setup/agent-runtime"],
  ]) assert.equal(isBootstrapRoute(route(m, u)), false, `${m} ${u}`);
});

test("no user → the one user_required 401; public routes still pass", async () => {
  const { directory } = fakeDirectory(["alice"]);
  const app = appWith(directory);
  for (const path of ["/api/chat/sessions", "/api/chat/bots", "/api/llm/working-memory/x/alice"]) {
    const response = await app.request(path);
    assert.equal(response.status, 401, path);
    assert.equal(response.headers.get("X-BawtHub-User-Required"), "1");
    assert.deepEqual(await response.json(), { error: "Select a user", code: "user_required" });
  }
  assert.deepEqual(await (await app.request("/api/chat/proxy/v1/profiles?entity_type=user")).json(), { user: null });
});

test("a selected user must be a live profile, via header or cookie; the header wins", async () => {
  const { directory } = fakeDirectory(["alice", "bob"]);
  const app = appWith(directory);
  const ask = async (headers: Record<string, string>) => {
    const response = await app.request("/api/chat/sessions", { headers });
    return { status: response.status, body: response.status === 200 ? await response.json() : null };
  };
  assert.deepEqual(await ask({ "x-bawthub-subject": "alice" }), { status: 200, body: { user: "alice" } });
  assert.deepEqual(await ask({ cookie: "bawthub-subject=bob" }), { status: 200, body: { user: "bob" } });
  assert.deepEqual(await ask({ "x-bawthub-subject": "alice", cookie: "bawthub-subject=bob" }), { status: 200, body: { user: "alice" } });
  const rejected: Array<Record<string, string>> = [
    { "x-bawthub-subject": "nobody" }, { cookie: "bawthub-subject=operator" }, { "x-bawthub-subject": "default" }, { "x-bawthub-subject": "../x" },
  ];
  for (const headers of rejected) {
    assert.equal((await ask(headers)).status, 401, JSON.stringify(headers));
  }
});

test("bootstrap routes pass only while no user exists", async () => {
  const state = fakeDirectory([]);
  const app = appWith(state.directory);
  assert.equal((await app.request("/api/chat/bots")).status, 200);
  assert.equal((await app.request("/api/chat/proxy/v1/setup/seed", { method: "POST" })).status, 200);
  assert.equal((await app.request("/api/chat/sessions")).status, 401);
  state.set(["alice"]);
  assert.equal((await app.request("/api/chat/bots")).status, 401);
});

test("directory outage is a 503, except on always-public routes", async () => {
  const { directory } = fakeDirectory("down");
  const app = appWith(directory);
  const response = await app.request("/api/chat/sessions", { headers: { "x-bawthub-subject": "alice" } });
  assert.equal(response.status, 503);
  assert.equal(((await response.json()) as { code: string }).code, "user_directory_unavailable");
  assert.equal((await app.request("/api/chat/bots")).status, 503);
  assert.equal((await app.request("/api/health", { headers: { "x-bawthub-subject": "alice" } })).status, 200);
});

test("an authenticated actor always wins over any selection and needs no directory", async () => {
  const { directory, calls } = fakeDirectory("down");
  const app = appWith(directory, {}, "alice");
  const response = await app.request("/api/chat/sessions", { headers: { "x-bawthub-subject": "bob", cookie: "bawthub-subject=bob" } });
  assert.deepEqual(await response.json(), { user: "alice" });
  assert.deepEqual(calls.has, []);
});

test("prod `anonymous` policy: no selection counts; only probes and the service token pass without a user", async () => {
  const { directory, calls } = fakeDirectory(["alice"]);
  const app = appWith(directory, { NODE_ENV: "production" });
  const response = await app.request("/api/tasks/tasks", { headers: { "x-bawthub-subject": "alice" } });
  assert.equal(response.status, 401);
  assert.equal(((await response.json()) as { code: string }).code, "user_required");
  assert.deepEqual(await (await app.request("/api/health")).json(), { user: null });
  assert.equal((await app.request("/api/chat/proxy/v1/profiles?entity_type=user")).status, 401, "no user list");
  const token = "t".repeat(48);
  const service = new Hono<AppEnv>();
  service.use("*", createServiceAuth({ sessions: false, env: { BAWTHUB_SERVICE_TOKEN: token } }));
  service.route("/", app);
  assert.equal((await service.request("/api/tasks/tasks", { headers: { authorization: `Bearer ${token}` } })).status, 200);
  assert.deepEqual(calls.has, []);
});

test("successful profile writes drop the directory cache", async () => {
  const { directory, calls } = fakeDirectory(["alice"]);
  const app = appWith(directory);
  const headers = { "x-bawthub-subject": "alice" };
  await app.request("/api/chat/proxy/v1/profiles/user/bob", { method: "PATCH", headers });
  await app.request("/api/llm/profiles/bob", { method: "DELETE", headers });
  await app.request("/api/chat/proxy/v1/profiles?entity_type=user", { headers });
  assert.equal(calls.invalidations, 2);
});

test("forwarded email: with the proxy's secret → that profile wins over the hint; without it or untrusted → ignored", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ ok: true });
    if (url.pathname === "/v1/profiles/lookup") return Response.json({ found: true, entity_id: "alice" });
    throw new Error(`unexpected fetch ${url}`);
  });
  const previous = { ...process.env };
  process.env.BAWTHUB_IDENTITY_PROXY_SECRET = "p".repeat(40);
  const { directory } = fakeDirectory(["alice", "bob"]);
  const app = new Hono<AppEnv>();
  app.use("*", authMiddleware);
  app.use("/api/*", createUserGuard(directory, {}, null, LAN));
  app.all("/api/*", (c) => c.json({ user: requestUser(c), verified: verifiedUser(c)?.id ?? null }));
  const forged = { "x-forwarded-email": "alice@example.test", "x-bawthub-subject": "bob" };
  const headers = { ...forged, "x-bawthub-proxy-secret": "p".repeat(40) };
  try {
    process.env.BAWTHUB_IDENTITY_HEADERS = "trusted";
    assert.deepEqual(await (await app.request("/api/chat/sessions", { headers })).json(), { user: "alice", verified: "alice" });
    for (const secret of [undefined, "wrong", "p".repeat(39)]) {
      const sent = secret ? { ...forged, "x-bawthub-proxy-secret": secret } : forged;
      assert.deepEqual(await (await app.request("/api/chat/sessions", { headers: sent })).json(), { user: "bob", verified: null });
    }
    process.env.BAWTHUB_IDENTITY_HEADERS = "untrusted";
    assert.deepEqual(await (await app.request("/api/chat/sessions", { headers })).json(), { user: "bob", verified: null });
    const spoofOnly = await app.request("/api/chat/sessions", { headers: { "x-forwarded-email": "alice@example.test" } });
    assert.equal(spoofOnly.status, 401);
  } finally {
    process.env = previous;
  }
});

test("sessions off: the identity probe reports sign-in as off, signed in by proxy or not", async () => {
  for (const actor of ["_anonymous", "alice"]) {
    const app = new Hono<AppEnv>();
    app.use("*", async (c, next) => {
      setProxyIdentity(c, { entityId: actor === "_anonymous" ? null : actor, email: null, presented: actor !== "_anonymous" });
      await next();
    });
    app.use("/api/*", createUserGuard(fakeDirectory(["alice"]).directory, { NODE_ENV: "development" }, null, LAN));
    app.get("/api/chat/auth", (c) => c.json({ sign_in: signInStatus(c) }));
    assert.deepEqual(await (await app.request("/api/chat/auth")).json(), { sign_in: "off" });
  }
});

test("a presented proxy identity that failed to resolve never falls back to a picked subject (TASK-1564)", async () => {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setProxyIdentity(c, { entityId: null, email: "someone@example.test", presented: true });
    await next();
  });
  app.use("/api/*", createUserGuard(fakeDirectory(["alice"]).directory, { BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY: "selected-subject" }, null, LAN));
  app.all("/api/*", (c) => c.json({ user: requestUser(c) }));
  const picked = await app.request("/api/chat/bots", { headers: { "x-bawthub-subject": "alice", cookie: "bawthub-subject=alice" } });
  assert.equal(picked.status, 401, "the proxy said who this is; a picked user must not override it");
  const probe = await app.request("/api/chat/auth", { headers: { "x-bawthub-subject": "alice" } });
  assert.deepEqual(await probe.json(), { user: null }, "the identity probe stays public but carries no user");
});

test("selected-subject admits a verified service caller with no user, and only a verified one", async () => {
  const TOKEN = "t".repeat(48);
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setProxyIdentity(c, { entityId: null, email: null, presented: false });
    await next();
  });
  app.use("*", createServiceAuth({ sessions: false, env: { BAWTHUB_SERVICE_TOKEN: TOKEN } }));
  app.use("/api/*", createUserGuard(fakeDirectory(["alice"]).directory, { BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY: "selected-subject" }, null, LAN));
  app.all("/api/*", (c) => c.json({ user: requestUser(c) }));
  const cron = { "x-agent-cron": "bootstrap-verify" };
  const protectedPath = "/api/chat/sessions";
  const ok = await app.request(protectedPath, { headers: { ...cron, authorization: `Bearer ${TOKEN}` } });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { user: null }, "a service caller is never a person");
  assert.equal((await app.request(protectedPath, { headers: cron })).status, 401, "attribution without the token earns nothing");
  assert.equal((await app.request(protectedPath, { headers: { ...cron, authorization: "Bearer wrong" } })).status, 401);
  assert.equal((await app.request(protectedPath, { headers: { authorization: `Bearer ${TOKEN}` } })).status, 200, "the token alone is the service");
});

test("enroll keeps sessions-off identity and authority; only the status changes (TASK-2426)", async () => {
  const { directory } = fakeDirectory(["operator"]);
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setProxyIdentity(c, { entityId: "operator", email: null, presented: true });
    await next();
  });
  app.use("/api/*", withEnrollStatus(createUserGuard(directory, {}, null, LAN)));
  app.all("/api/*", (c) => c.json({ user: requestUser(c), status: signInStatus(c), admin: requestUserIsAdmin(c) }));
  assert.deepEqual(await (await app.request("/api/chat/auth")).json(), { user: "operator", status: "enroll", admin: true });
});

test("sessions off or enroll: a connection token names its owner, never as admin; a bad one is refused", async () => {
  const tokens = {
    async sessionUser(c: { req: { header(n: string): string | undefined } }) {
      const auth = c.req.header("authorization");
      if (auth === "Bearer bhpat_good") return { status: "user" as const, user: { entityId: "alice", email: "a@example.test", role: null } };
      if (auth === "Bearer bhpat_down") return { status: "unavailable" as const };
      return { status: "none" as const };
    },
  };
  const app = new Hono<AppEnv>();
  app.use("/api/*", withEnrollStatus(createUserGuard(fakeDirectory(["alice", "bob"]).directory, {}, null, LAN, tokens as never)));
  app.get("/api/me", (c) => c.json({ user: requestUser(c), admin: requestUserIsAdmin(c), sign_in: signInStatus(c) }));
  const get = (auth: string, extra: Record<string, string> = {}) => app.request("/api/me", { headers: { authorization: auth, ...extra } });

  const ok = await get("Bearer bhpat_good");
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { user: "alice", admin: false, sign_in: "user" });
  // A refused token never falls back to a picked subject.
  assert.equal((await get("Bearer bhpat_bad", { "x-bawthub-subject": "bob" })).status, 401);
  assert.equal((await get("Bearer bhpat_down")).status, 503);
});
