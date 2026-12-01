// TASK-1467 slice 2: with sign-in sessions on, a session is the only way to
// be a user. The proxy identity and the picker are ignored, a verified
// service caller passes with no user, and an outage is 503, never a guess.
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { requestUser, setProxyIdentity, signInStatus, verifiedUser } from "./requestUser";
import { createUserGuard, type SessionSource } from "./userGuard";
import type { UserDirectory } from "./userDirectory";
import type { SessionLookup } from "../auth/runtime";
import { createServiceAuth } from "../../middleware/serviceAuth";

const TOKEN = "z".repeat(40);
process.env.BAWTHUB_SERVICE_TOKEN = TOKEN;

const directory: UserDirectory = {
  has: async (id) => id === "picked",
  size: async () => 1,
  list: async () => ["picked"],
  invalidate: () => {},
};

function appWith(lookup: SessionLookup, proxyActor: string | null = null) {
  const sessions: SessionSource = { sessionUser: async () => lookup };
  const app = new Hono<AppEnv>();
  app.use("/api/*", createServiceAuth({ sessions: true }));
  app.use("*", async (c, next) => {
    setProxyIdentity(c, { entityId: proxyActor, email: null, presented: !!proxyActor });
    await next();
  });
  app.use("/api/*", createUserGuard(directory, { NODE_ENV: "development" }, sessions));
  app.get("/api/chat/auth", (c) => c.json({ user: requestUser(c), sign_in: signInStatus(c) }));
  app.all("/api/*", (c) => c.json({ user: requestUser(c), verified: verifiedUser(c)?.via ?? null }));
  return app;
}

const none: SessionLookup = { status: "none" };
const alice: SessionLookup = { status: "user", user: { entityId: "alice", email: "a@example.test", role: "admin" } };

test("a session is the request user and counts as verified", async () => {
  const res = await appWith(alice).request("/api/tasks/tasks");
  assert.deepEqual(await res.json(), { user: "alice", verified: "session" });
});

test("no session: the picker and the proxy identity are ignored → 401", async () => {
  const picked = await appWith(none).request("/api/tasks/tasks", { headers: { "X-BawtHub-Subject": "picked", cookie: "bawthub-subject=picked" } });
  assert.equal(picked.status, 401);
  assert.equal(picked.headers.get("X-BawtHub-User-Required"), "1");
  assert.equal((await appWith(none, "operator").request("/api/tasks/tasks")).status, 401);
});

test("no session: the user list is no longer public; probes and logging still are", async () => {
  assert.equal((await appWith(none).request("/api/chat/proxy/v1/profiles?entity_type=user")).status, 401);
  assert.equal((await appWith(none).request("/api/chat/auth")).status, 200);
  assert.equal((await appWith(none).request("/api/health")).status, 200);
  // The first-run profile bootstrap of the picker era is gone too.
  assert.equal((await appWith(none).request("/api/chat/proxy/v1/setup/seed", { method: "POST" })).status, 401);
});

test("a verified service caller passes with no user; a forged bot header does not", async () => {
  const bot = await appWith(none).request("/api/tasks/tasks", { headers: { authorization: `Bearer ${TOKEN}`, "x-agent-bot-id": "byte" } });
  assert.deepEqual(await bot.json(), { user: null, verified: null });
  assert.equal((await appWith(none).request("/api/tasks/tasks", { headers: { "x-agent-bot-id": "byte" } })).status, 401);
});

test("sessions unavailable → 503 for user routes, public probes still answer", async () => {
  const res = await appWith({ status: "unavailable" }).request("/api/tasks/tasks");
  assert.equal(res.status, 503);
  assert.equal(((await res.json()) as { code: string }).code, "auth_unavailable");
  assert.equal((await appWith({ status: "unavailable" }).request("/api/health")).status, 200);
});

test("a verified service caller never touches Better Auth, so a sign-in outage can't take it down", async () => {
  const sessions: SessionSource = { sessionUser: async () => { throw new Error("better auth down"); } };
  const app = new Hono<AppEnv>();
  app.use("/api/*", createServiceAuth({ sessions: true }));
  app.use("/api/*", createUserGuard(directory, { NODE_ENV: "development" }, sessions));
  app.all("/api/*", (c) => c.json({ user: requestUser(c) }));
  const bot = await app.request("/api/tasks/tasks", { headers: { authorization: `Bearer ${TOKEN}`, "x-agent-bot-id": "byte" } });
  assert.equal(bot.status, 200);
  assert.deepEqual(await bot.json(), { user: null });
  const cron = await app.request("/api/tasks/tasks", { headers: { authorization: `Bearer ${TOKEN}`, "x-agent-cron": "pm" } });
  assert.equal(cron.status, 200);
});

test("Better Auth down: unverified and forged callers fail closed, never anonymous", async () => {
  const down = appWith({ status: "unavailable" });
  const forged = await down.request("/api/tasks/tasks", { headers: { "x-agent-bot-id": "byte" } });
  assert.equal(forged.status, 503);
  assert.equal(((await forged.json()) as { code: string }).code, "auth_unavailable");
  const wrongToken = await down.request("/api/tasks/tasks", { headers: { authorization: `Bearer ${"y".repeat(40)}`, "x-agent-bot-id": "byte" } });
  assert.equal(wrongToken.status, 401);
  const picked = await down.request("/api/tasks/tasks", { headers: { "X-BawtHub-Subject": "picked" } });
  assert.equal(picked.status, 503);
  assert.equal((await appWith({ status: "unavailable" }, "operator").request("/api/tasks/tasks")).status, 503);
});

test("the identity probe reports the session outcome (slice 2b), whatever the proxy says", async () => {
  const probe = async (lookup: SessionLookup, proxy: string | null = null) =>
    (await appWith(lookup, proxy).request("/api/chat/auth")).json();
  assert.deepEqual(await probe(alice), { user: "alice", sign_in: "user" });
  assert.deepEqual(await probe(none, "operator"), { user: null, sign_in: "none" });
  assert.deepEqual(await probe({ status: "unavailable" }), { user: null, sign_in: "unavailable" });
});
