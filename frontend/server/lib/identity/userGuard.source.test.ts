import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { requestUser, setProxyIdentity } from "./requestUser";
import { createUserGuard } from "./userGuard";
import type { UserDirectory } from "./userDirectory";
import { requestSourceChain, sourceChainAllowed, subjectSourceAllowList } from "./subjectSource";

// TASK-1653: selected-subject is honored only from private sources.

const directory = (users: string[]): UserDirectory => ({
  async has(id) { return users.includes(id); },
  async size() { return users.length; },
  async list() { return [...users]; },
  invalidate() {},
});

/** The guard behind a fake socket peer; forwarding headers come from the request. */
function appFrom(peer: string | null, users = ["alice"], env: NodeJS.ProcessEnv = { NODE_ENV: "development" }) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setProxyIdentity(c, { entityId: null, email: null, presented: false });
    await next();
  });
  app.use("/api/*", createUserGuard(directory(users), env, null, (c) =>
    requestSourceChain(peer, c.req.header("x-forwarded-for"), c.req.header("x-real-ip"))));
  app.all("/api/*", (c) => c.json({ user: requestUser(c) }));
  return app;
}

const picked = { "x-bawthub-subject": "alice" };

test("public source + subject header → 401, private source → 200", async () => {
  assert.equal((await appFrom("203.0.113.9").request("/api/chat/sessions", { headers: picked })).status, 401);
  const lan = await appFrom("192.168.1.20").request("/api/chat/sessions", { headers: picked });
  assert.equal(lan.status, 200);
  assert.deepEqual(await lan.json(), { user: "alice" });
  assert.equal((await appFrom("::ffff:10.0.0.5").request("/api/chat/sessions", { headers: picked })).status, 200);
  assert.equal((await appFrom("fd12::1").request("/api/chat/sessions", { headers: picked })).status, 200);
});

test("behind a private proxy, the forwarded public client is refused", async () => {
  const proxy = appFrom("172.27.0.5");
  assert.equal((await proxy.request("/api/chat/sessions", { headers: { ...picked, "x-forwarded-for": "198.51.100.4" } })).status, 401);
  assert.equal((await proxy.request("/api/chat/sessions", { headers: { ...picked, "x-real-ip": "198.51.100.4" } })).status, 401);
  assert.equal((await proxy.request("/api/chat/sessions", { headers: { ...picked, "x-forwarded-for": "10.0.0.7" } })).status, 200);
});

test("spoofed private XFF from an untrusted hop doesn't open the gate", async () => {
  // The client prepends a private hop; the proxy appends the real public client.
  const proxy = appFrom("172.27.0.5");
  const res = await proxy.request("/api/chat/sessions", { headers: { ...picked, "x-forwarded-for": "10.0.0.1, 203.0.113.9" } });
  assert.equal(res.status, 401);
  // A public peer sending a private XFF is still public.
  assert.equal((await appFrom("203.0.113.9").request("/api/chat/sessions", { headers: { ...picked, "x-forwarded-for": "127.0.0.1" } })).status, 401);
  // A malformed hop fails closed.
  assert.equal((await proxy.request("/api/chat/sessions", { headers: { ...picked, "x-forwarded-for": "not-an-ip" } })).status, 401);
});

test("unknown peer fails closed", async () => {
  assert.equal((await appFrom(null).request("/api/chat/sessions", { headers: picked })).status, 401);
});

test("from a public source: no user list, no bootstrap, probes still pass", async () => {
  const pub = appFrom("203.0.113.9");
  assert.equal((await pub.request("/api/chat/proxy/v1/profiles?entity_type=user")).status, 401);
  assert.equal((await pub.request("/api/health")).status, 200);
  assert.equal((await pub.request("/api/chat/auth")).status, 200);
  const empty = appFrom("203.0.113.9", []);
  assert.equal((await empty.request("/api/chat/bots")).status, 401);
  assert.equal((await appFrom("10.0.0.2", []).request("/api/chat/bots")).status, 200);
});

test("operator allowlist extends the private ranges; invalid entries are a startup error", async () => {
  const env = { NODE_ENV: "development", BAWTHUB_SUBJECT_SOURCE_ALLOW: "100.64.0.0/10" };
  assert.equal((await appFrom("100.100.1.1", ["alice"], env).request("/api/chat/sessions", { headers: picked })).status, 200);
  assert.equal((await appFrom("100.100.1.1").request("/api/chat/sessions", { headers: picked })).status, 401);
  assert.throws(() => subjectSourceAllowList({ BAWTHUB_SUBJECT_SOURCE_ALLOW: "10.0.0.0/33" }), /invalid entries/);
});

test("anonymous policy refuses a picked subject whatever its source", async () => {
  for (const peer of ["203.0.113.9", "192.168.1.20"]) {
    const app = appFrom(peer, ["alice"], { NODE_ENV: "production" });
    assert.equal((await app.request("/api/chat/sessions", { headers: picked })).status, 401, peer);
    assert.equal((await app.request("/api/health")).status, 200, peer);
  }
});

test("sourceChainAllowed requires every hop", () => {
  const allow = subjectSourceAllowList({});
  assert.equal(sourceChainAllowed(["10.0.0.1", "192.168.0.1", "::1"], allow), true);
  assert.equal(sourceChainAllowed(["10.0.0.1", "8.8.8.8"], allow), false);
  assert.equal(sourceChainAllowed([], allow), false);
  assert.equal(sourceChainAllowed([null], allow), false);
});
