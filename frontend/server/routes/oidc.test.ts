import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createOidcRoutes } from "./oidc";
import type { AuthRuntime, SessionLookup } from "../lib/auth/runtime";

const ORIGIN = "https://bawthub.example.test";
const PROVIDER = { providerId: "authelia", displayName: "Authelia", clientId: "fixture-client", discoveryUrl: "https://idp.example.test/.well-known/openid-configuration" };

function setup(sessions = true, origin = ORIGIN) {
  let session: SessionLookup = { status: "none" };
  let saved: unknown = null;
  const writes: string[] = [];
  let reads = 0;
  let secretDown = false;
  let revision = 1;
  let providers = [PROVIDER];
  let published = 0;
  const runtime = {
    deployment: sessions ? { sessions: true, baseURL: origin } : { sessions: false },
    sessionUser: async () => session,
    getAuth: async () => { throw new Error("Unused by this route"); },
    clientIp: async () => null,
    allowAppPasskeys: async () => {},
  } as AuthRuntime;
  const authSettings = {
    findUnique: async () => ({ revision, passwordEnabled: true, trustedProxies: [], oidcProviders: providers }),
    upsert: async () => ({}),
    updateMany: async ({ where }: { where: { revision?: number } }) => {
      if (where.revision !== undefined && where.revision !== revision) return { count: 0 };
      revision++;
      return { count: 1 };
    },
    update: async (input: { data: { oidcProviders: typeof providers } }) => { saved = input; providers = input.data.oidcProviders; return {}; },
  };
  let lock = Promise.resolve();
  const db = { authSettings, $transaction: async (run: (tx: unknown) => Promise<void>) => {
    const previous = lock;
    let release!: () => void;
    lock = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    const before = revision;
    try { return await run({ authSettings }); }
    catch (error) { revision = before; throw error; }
    finally { release(); }
  } } as unknown as Pick<PrismaClient, "authSettings" | "$transaction">;
  const routes = createOidcRoutes(runtime, () => db, {
    readOidc: async () => { reads++; if (secretDown) throw new Error("sensitive transport error"); return "fixture-secret"; },
    writeOidc: async (id) => { writes.push(id); },
  }, async () => { published++; });
  return {
    routes, writes,
    session: (value: SessionLookup) => { session = value; },
    secretDown: () => { secretDown = true; },
    saved: () => saved, reads: () => reads, revision: () => revision, published: () => published,
  };
}
const admin: SessionLookup = { status: "user", user: { entityId: "owner", email: "owner@example.test", role: "admin" } };
const config = { providers: [PROVIDER], secrets: { authelia: "fixture-secret" } };
const put = (body: unknown = config, origin = ORIGIN) => ({
  method: "PUT", headers: { origin, "content-type": "application/json", authorization: "Bearer not-a-session", "remote-user": "admin" }, body: JSON.stringify(body),
});

test("OIDC discovery is off with sessions and otherwise exposes only names and IDs", async () => {
  assert.equal((await setup(false).routes.request(`${ORIGIN}/api/auth/oidc/providers`)).status, 404);
  const fixture = setup();
  const response = await fixture.routes.request(`${ORIGIN}/api/auth/oidc/providers`);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { providers: [{ providerId: "authelia", displayName: "Authelia" }] });
  assert.equal(fixture.reads(), 0);
});

test("neither service bearer nor identity headers authorize configuration without an admin session", async () => {
  const fixture = setup();
  assert.equal((await fixture.routes.request(`${ORIGIN}/api/auth/oidc/providers`, put())).status, 401);
  fixture.session({ status: "user", user: { entityId: "user", email: "u@example.test", role: "user" } });
  assert.equal((await fixture.routes.request(`${ORIGIN}/api/auth/oidc/providers`, put())).status, 403);
  fixture.session(admin);
  assert.equal((await fixture.routes.request(`${ORIGIN}/api/auth/oidc/providers`, put(config, "https://evil.example.test"))).status, 403);
  assert.equal(fixture.saved(), null);
  assert.deepEqual(fixture.writes, []);
});

test("same-origin admin save separates secrets from revisioned metadata", async () => {
  const fixture = setup();
  fixture.session(admin);
  const response = await fixture.routes.request(`${ORIGIN}/api/auth/oidc/providers`, put());
  assert.equal(response.status, 200);
  assert.deepEqual(fixture.writes, ["authelia"]);
  assert.doesNotMatch(JSON.stringify(fixture.saved()), /fixture-secret|secrets/);
  const saved = fixture.saved() as { data: { oidcProviders: unknown } };
  assert.equal(fixture.revision(), 2);
  assert.deepEqual(saved.data.oidcProviders, [PROVIDER]);
  assert.equal(fixture.published(), 1);
  assert.doesNotMatch(await response.text(), /fixture-secret|fixture-client/);
});

test("invalid configuration or unknown secret key writes nothing and echoes no input", async () => {
  const fixture = setup();
  fixture.session(admin);
  for (const body of [
    { providers: [{ ...PROVIDER, clientSecret: "private" }] },
    { ...config, secrets: { unknown: "private" } },
    { ...config, providers: [PROVIDER, PROVIDER] },
  ]) {
    const response = await fixture.routes.request(`${ORIGIN}/api/auth/oidc/providers`, put(body));
    assert.equal(response.status, 400);
    assert.doesNotMatch(await response.text(), /private/);
  }
  assert.equal(fixture.saved(), null);
  assert.deepEqual(fixture.writes, []);
});

test("missing retained secret refuses metadata save; an empty provider list disables OIDC", async () => {
  const fixture = setup();
  fixture.session(admin);
  fixture.secretDown();
  const missing = await fixture.routes.request(`${ORIGIN}/api/auth/oidc/providers`, put({ providers: [PROVIDER] }));
  assert.equal(missing.status, 503);
  assert.doesNotMatch(await missing.text(), /sensitive/);
  assert.equal(fixture.saved(), null);
  const disabled = await fixture.routes.request(`${ORIGIN}/api/auth/oidc/providers`, put({ providers: [] }));
  assert.equal(disabled.status, 200);
  assert.deepEqual(await disabled.json(), { providers: [] });
});

test("full metadata read requires a real admin session and never reads secrets", async () => {
  const fixture = setup();
  assert.equal((await setup(false).routes.request(`${ORIGIN}/api/auth/oidc/settings`)).status, 404);
  assert.equal((await fixture.routes.request(`${ORIGIN}/api/auth/oidc/settings`)).status, 401);
  fixture.session({ status: "user", user: { entityId: "user", email: null, role: "user" } });
  assert.equal((await fixture.routes.request(`${ORIGIN}/api/auth/oidc/settings`)).status, 403);
  fixture.session(admin);
  const response = await fixture.routes.request(`${ORIGIN}/api/auth/oidc/settings`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json() as { revision: number; providers: unknown[]; google: { error: string | null } };
  assert.equal(body.revision, 1);
  assert.deepEqual(body.providers, [PROVIDER]);
  assert.ok(body.google.error, ".test is not a Google-compatible domain");
  assert.equal(fixture.reads(), 0);
});

test("stale and concurrent revision saves claim before writing secrets", async () => {
  const fixture = setup();
  fixture.session(admin);
  const stale = await fixture.routes.request(`${ORIGIN}/api/auth/oidc/providers`, put({ ...config, expectedRevision: 0 }));
  assert.equal(stale.status, 409);
  assert.deepEqual(fixture.writes, []);
  assert.equal(fixture.reads(), 0);
  const responses = await Promise.all([1, 2].map(() =>
    fixture.routes.request(`${ORIGIN}/api/auth/oidc/providers`, put({ ...config, expectedRevision: 1 }))));
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  assert.deepEqual(fixture.writes, ["authelia"]);
  assert.equal(fixture.revision(), 2);
  assert.equal(fixture.published(), 1);
});

test("Google enable rejects incompatible origin before any credential or metadata write", async () => {
  const fixture = setup();
  fixture.session(admin);
  const response = await fixture.routes.request(`${ORIGIN}/api/auth/oidc/providers`, put({
    providers: [{ providerId: "google", displayName: "Google", clientId: "fixture.apps.googleusercontent.com", discoveryUrl: "https://accounts.google.com/.well-known/openid-configuration" }],
    secrets: { google: "fixture-secret" }, expectedRevision: 1,
  }));
  assert.equal(response.status, 400);
  assert.match((await response.json() as { error: string }).error, /public domain/);
  assert.deepEqual(fixture.writes, []);
  assert.equal(fixture.saved(), null);
});

test("Google configuration preserves other providers; removal disables only Google", async () => {
  const origin = "https://hub.example.com";
  const fixture = setup(true, origin);
  fixture.session(admin);
  const google = { providerId: "google", displayName: "Google", clientId: "fixture.apps.googleusercontent.com", discoveryUrl: "https://accounts.google.com/.well-known/openid-configuration" };
  assert.equal((await fixture.routes.request(`${origin}/api/auth/oidc/providers`, put({
    providers: [PROVIDER, google], secrets: { google: "fixture-secret" }, expectedRevision: 1,
  }, origin))).status, 200);
  assert.deepEqual(fixture.writes, ["google"]);
  assert.equal(fixture.reads(), 1, "retains generic provider credential");
  const disabled = await fixture.routes.request(`${origin}/api/auth/oidc/providers`, put({ providers: [PROVIDER], expectedRevision: 2 }, origin));
  assert.equal(disabled.status, 200);
  assert.deepEqual(await disabled.json(), { providers: [{ providerId: "authelia", displayName: "Authelia" }] });
});
