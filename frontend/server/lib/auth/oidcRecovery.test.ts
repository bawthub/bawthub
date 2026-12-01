import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthRuntime } from "./runtime";
import { createSettingsReader } from "./settings";
import { AuthUnavailable } from "./secrets";
import { requestWithClientIp } from "./clientIp";
import { createOidcRoutes } from "../../routes/oidc";

const ORIGIN = "https://bawthub.example.test";
const PROVIDER = { providerId: "authelia", displayName: "Authelia", clientId: "fixture-client", discoveryUrl: "https://idp.example.test/.well-known/openid-configuration" };
const json = (body: unknown, cookie = "") => ({
  method: "POST", headers: { origin: ORIGIN, cookie, "content-type": "application/json" }, body: JSON.stringify(body),
});
let peer = 100;

function fixture(t: test.TestContext, metadata: unknown = [PROVIDER]) {
  let now = 0;
  let down = true;
  let reads = 0;
  const healthy = new Set<string>();
  const warnings: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); });
  t.mock.method(globalThis, "fetch", async () => Response.json({
    issuer: "https://idp.example.test", authorization_endpoint: "https://idp.example.test/authorize",
    token_endpoint: "https://idp.example.test/token", jwks_uri: "https://idp.example.test/jwks",
    id_token_signing_alg_values_supported: ["RS256"],
  }));
  const row = { revision: 1, passwordEnabled: true, trustedProxies: [], oidcProviders: metadata };
  const authSettings = {
    findUnique: async () => row,
    upsert: async () => row,
    updateMany: async () => { row.revision++; return { count: 1 }; },
    update: async ({ data }: { data: { oidcProviders: unknown } }) => { row.oidcProviders = data.oidcProviders; return row; },
  };
  const db = { authSettings, $transaction: async (run: (tx: unknown) => Promise<unknown>) => run({ authSettings }) } as unknown as Pick<PrismaClient, "authSettings" | "$transaction">;
  const settings = createSettingsReader(() => db, () => now);
  const store = memoryAdapter({ authUser: [], authAccount: [], authSession: [], authVerification: [], authPasskey: [] });
  const ip = `203.0.113.${peer++}`;
  const runtime = createAuthRuntime({
    deployment: { sessions: true, baseURL: ORIGIN },
    secret: async () => "x".repeat(43),
    oidcSecret: async (id) => { reads++; if (down && !healthy.has(id)) throw new AuthUnavailable("private-error-detail"); return "restored"; },
    settings: settings.get, database: () => store, peer: () => ip, now: () => now,
  });
  const app = new Hono();
  app.route("/", createOidcRoutes(runtime, () => db, {
    readOidc: async () => { throw new Error("Must not read a removed provider"); },
    writeOidc: async () => { throw new Error("Must not write a removed provider"); },
  }, async () => {}));
  app.all("/api/auth/*", async (c) => (await runtime.getAuth()).handler(requestWithClientIp(c.req.raw, await runtime.clientIp(c))));
  app.get("/me", async (c) => c.json(await runtime.sessionUser(c)));
  return { app, runtime, row, warnings, reads: () => reads, time: (value: number) => { now = value; }, restore: () => { down = false; }, healthy: (id: string) => { healthy.add(id); } };
}

async function login(f: ReturnType<typeof fixture>) {
  await (await f.runtime.getAuth()).api.createUser({ body: {
    email: "owner@example.test", password: "correct horse battery", name: "Owner", role: "admin", data: { entityId: "owner" },
  } });
  const response = await f.app.request(`${ORIGIN}/api/auth/sign-in/email`, json({ email: "owner@example.test", password: "correct horse battery" }));
  assert.equal(response.status, 200);
  return response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
}

test("unreadable provider secret preserves password, passkey options, existing sessions and admin disable", async (t) => {
  const f = fixture(t);
  const cookie = await login(f);
  const passkey = await f.app.request(`${ORIGIN}/api/auth/passkey/generate-authenticate-options`, { headers: { origin: ORIGIN } });
  assert.equal(passkey.status, 200);
  const me = await f.app.request(`${ORIGIN}/me`, { headers: { cookie } });
  assert.equal((await me.json() as { status: string }).status, "user");
  const disabled = await f.app.request(`${ORIGIN}/api/auth/oidc/providers`, { ...json({ providers: [] }, cookie), method: "PUT" });
  assert.equal(disabled.status, 200);
  assert.deepEqual(f.row.oidcProviders, []);
  f.time(5_001);
  const after = await f.app.request(`${ORIGIN}/me`, { headers: { cookie } });
  assert.equal((await after.json() as { status: string }).status, "user");
  assert.ok(f.warnings.some((value) => value.includes("local sign-in remains enabled")));
  assert.doesNotMatch(f.warnings.join("\n"), /private-error-detail/);
});

test("a repaired provider is retried on a later request without losing local sessions", async (t) => {
  const f = fixture(t);
  const cookie = await login(f);
  const degraded = await f.runtime.getAuth();
  assert.equal(f.reads(), 1);
  f.restore();
  f.time(4_999);
  assert.equal(await f.runtime.getAuth(), degraded);
  assert.equal(f.reads(), 1);
  f.time(5_000);
  const repaired = await f.runtime.getAuth();
  assert.notEqual(repaired, degraded);
  assert.equal(f.reads(), 2);
  assert.ok((await repaired.$context).socialProviders.some((provider) => provider.id === "authelia"));
  const after = await f.app.request(`${ORIGIN}/me`, { headers: { cookie } });
  assert.equal((await after.json() as { status: string }).status, "user");
});

test("malformed stored OIDC metadata disables federation, not local recovery", async (t) => {
  const f = fixture(t, [{ ...PROVIDER, discoveryUrl: "not a URL" }]);
  const cookie = await login(f);
  assert.equal(f.reads(), 0);
  const disabled = await f.app.request(`${ORIGIN}/api/auth/oidc/providers`, { ...json({ providers: [] }, cookie), method: "PUT" });
  assert.equal(disabled.status, 200);
  assert.ok(f.warnings.some((value) => value.includes("Invalid OIDC metadata ignored")));
});

test("one unavailable provider does not disable another provider that loaded", async (t) => {
  const f = fixture(t, [PROVIDER, { ...PROVIDER, providerId: "working", displayName: "Working provider" }]);
  f.healthy("working");
  const context = await (await f.runtime.getAuth()).$context;
  assert.deepEqual(context.socialProviders.map((provider) => provider.id), ["working"]);
  assert.equal(f.reads(), 2);
});
