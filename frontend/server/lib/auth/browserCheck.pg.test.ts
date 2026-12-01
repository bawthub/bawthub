// TASK-1659: browser-check sessions against real PostgreSQL and Better Auth.
// The minted cookies sign in as the non-admin browser-check account only,
// never refresh past the cap, are attributed to the minting bot, and the
// route answers only verified bot callers on a sessions-on deployment.
// Needs TENANT_PG_TEST_URL on a THROWAWAY cluster (pgTestDatabase.ts).
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";
import type * as BrowserCheck from "./browserCheck";
import type { AuthRuntime } from "./runtime";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let runtime: AuthRuntime;
let BC: typeof BrowserCheck;
let routesFor: typeof import("../../routes/internal-browser-check").createBrowserCheckRoutes;
let serviceAuth: typeof import("../../middleware/serviceAuth").createServiceAuth;

const ORIGIN = "https://bawthub.example.test";
const TOKEN = "t".repeat(48);
const env = { BAWTHUB_SERVICE_TOKEN: TOKEN } as NodeJS.ProcessEnv;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1659");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../prisma"));
  BC = await import("./browserCheck");
  ({ createBrowserCheckRoutes: routesFor } = await import("../../routes/internal-browser-check"));
  ({ createServiceAuth: serviceAuth } = await import("../../middleware/serviceAuth"));
  const { createAuthRuntime } = await import("./runtime");
  const { prismaDatabase } = await import("./instance");
  const { DEFAULT_AUTH_SETTINGS } = await import("./settings");
  runtime = createAuthRuntime({
    deployment: { sessions: true, baseURL: ORIGIN },
    secret: async () => "q".repeat(43),
    settings: async () => DEFAULT_AUTH_SETTINGS,
    database: () => prismaDatabase(prisma),
    peer: () => "203.0.113.9",
  });
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

beforeEach(async () => {
  if (skip) return;
  await db!.raw.query(`TRUNCATE "AuthBootstrap", "AuthSession", "AuthAccount", "AuthPasskey", "AuthUser" CASCADE`);
});

function cookieHeader(minted: BrowserCheck.BrowserCheckSession): string {
  return minted.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
}

/** What the app's userGuard sees for these cookies. */
async function whoIs(cookie: string) {
  const app = new Hono();
  app.get("/who", async (c) => c.json(await runtime.sessionUser(c)));
  return (await app.request("/who", { headers: { cookie } })).json();
}

function internal(rt: AuthRuntime) {
  const app = new Hono();
  app.use("*", serviceAuth({ sessions: true, requireToken: true, env }));
  app.route("/", routesFor(rt, () => prisma));
  return app;
}

const mint = (bot = "loopy") => runtime.getAuth().then((auth) => BC.mintBrowserCheckSession(auth, prisma, bot, () => {}));

test("a minted session signs in as the non-admin browser-check account, attributed to the bot", { skip }, async () => {
  const minted = await mint("loopy");
  assert.deepEqual(await whoIs(cookieHeader(minted)), { status: "user", user: { entityId: "browser-check", email: null, role: "user" } });
  const { rows } = await db!.raw.query(
    `SELECT u.role, s."userAgent", extract(epoch FROM s."expiresAt" - now())::int AS ttl,
            (SELECT count(*)::int FROM "AuthAccount" a WHERE a."userId" = u.id) AS accounts
       FROM "AuthSession" s JOIN "AuthUser" u ON u.id = s."userId"`,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].role, "user");
  assert.equal(rows[0].userAgent, "browser-check:loopy");
  assert.equal(rows[0].accounts, 0, "no password or linked account: the session is the only way in");
  assert.ok(rows[0].ttl <= BC.BROWSER_CHECK_TTL_S && rows[0].ttl > BC.BROWSER_CHECK_TTL_S - 60);
  // A second mint reuses the account.
  await mint("codex");
  assert.equal((await db!.raw.query(`SELECT count(*)::int AS n FROM "AuthUser"`)).rows[0].n, 1);
});

test("use never extends the session, and the cap holds whatever expiresAt says", { skip }, async () => {
  const minted = await mint();
  const auth = await runtime.getAuth();
  const before = (await db!.raw.query(`SELECT "expiresAt" FROM "AuthSession"`)).rows[0].expiresAt.valueOf();
  await auth.api.getSession({ headers: new Headers({ cookie: cookieHeader(minted) }) });
  const afterUse = (await db!.raw.query(`SELECT "expiresAt" FROM "AuthSession"`)).rows[0].expiresAt.valueOf();
  assert.equal(afterUse, before, "Better Auth did not refresh the session");
  // Even if something pushed expiresAt out, a session older than the cap is refused.
  await db!.raw.query(`UPDATE "AuthSession" SET "createdAt" = now() - interval '61 minutes', "expiresAt" = now() + interval '7 days'`);
  assert.deepEqual(await whoIs(cookieHeader(minted)), { status: "none" });
});

test("an admin browser-check account is refused at mint and at use", { skip }, async () => {
  const minted = await mint();
  await db!.raw.query(`UPDATE "AuthUser" SET role = 'admin'`);
  assert.deepEqual(await whoIs(cookieHeader(minted)), { status: "none" });
  await assert.rejects(mint(), (e: BrowserCheck.BrowserCheckError) => e.code === "browser_check_admin");
});

test("the route needs the service token and a verified bot caller", { skip }, async () => {
  const app = internal(runtime);
  const post = (headers: Record<string, string>) => app.request("/internal/auth/browser-check-session", { method: "POST", headers });
  assert.equal((await post({})).status, 401);
  assert.equal((await post({ authorization: "Bearer wrong", "x-agent-bot-id": "loopy" })).status, 401);
  assert.equal((await post({ authorization: `Bearer ${TOKEN}` })).status, 403);
  assert.equal((await post({ authorization: `Bearer ${TOKEN}`, "x-agent-cron": "nightly" })).status, 403);
  const ok = await post({ authorization: `Bearer ${TOKEN}`, "x-agent-bot-id": "loopy" });
  assert.equal(ok.status, 201);
  const body = (await ok.json()) as BrowserCheck.BrowserCheckSession;
  assert.equal(body.entityId, "browser-check");
  assert.deepEqual(await whoIs(cookieHeader(body)), { status: "user", user: { entityId: "browser-check", email: null, role: "user" } });
});

test("with sessions off the route does not exist", { skip }, async () => {
  const off = { ...runtime, deployment: { sessions: false, baseURL: ORIGIN } } as AuthRuntime;
  const app = new Hono();
  app.route("/", routesFor(off, () => prisma));
  assert.equal((await app.request("/internal/auth/browser-check-session", { method: "POST" })).status, 404);
  assert.equal((await db!.raw.query(`SELECT count(*)::int AS n FROM "AuthUser"`)).rows[0].n, 0);
});

// TASK-1485: the session cap must also cap the account. Credential rows go
// through the same adapter for every endpoint (passkey, link, OAuth consent).
test("the browser-check account can hold sessions but never a credential", { skip }, async () => {
  const minted = await mint("loopy");
  const auth = await runtime.getAuth();
  const ctx = await auth.$context;
  const bc = await prisma.authUser.findUniqueOrThrow({ where: { entityId: "browser-check" }, select: { id: true } });
  const owner = await ctx.internalAdapter.createUser({
    name: "Owner", email: "owner@example.test", emailVerified: true, entityId: "owner-1", role: "admin",
  }, { method: "admin" });
  const passkey = (userId: string, n: number) => ctx.adapter.create({
    model: "passkey",
    data: { userId, publicKey: "pk", credentialID: `cred-${n}`, counter: 0, deviceType: "singleDevice", backedUp: false },
  });
  const refused = (error: unknown) => {
    assert.ok(error && typeof error === "object" && "body" in error);
    assert.equal((error as { body: { code: string } }).body.code, "BROWSER_CHECK_SESSION_ONLY");
    return true;
  };
  await assert.rejects(passkey(bc.id, 1), refused);
  await assert.rejects(ctx.internalAdapter.linkAccount({ userId: bc.id, providerId: "credential", accountId: bc.id, password: "x" }), refused);
  await assert.rejects(ctx.adapter.transaction((tx) => tx.create({
    model: "account", data: { userId: bc.id, providerId: "oidc", accountId: "sub-1" },
  })), refused);
  await passkey(owner.id, 2);
  const { rows } = await db!.raw.query(
    `SELECT (SELECT count(*)::int FROM "AuthPasskey" p WHERE p."userId" = $1) AS bc_passkeys,
            (SELECT count(*)::int FROM "AuthAccount" a WHERE a."userId" = $1) AS bc_accounts,
            (SELECT count(*)::int FROM "AuthPasskey" p WHERE p."userId" = $2) AS owner_passkeys`,
    [bc.id, owner.id],
  );
  assert.deepEqual(rows[0], { bc_passkeys: 0, bc_accounts: 0, owner_passkeys: 1 });
  // Minting more sessions and signing in with them still works.
  assert.deepEqual(await whoIs(cookieHeader(await mint("codex"))), { status: "user", user: { entityId: "browser-check", email: null, role: "user" } });
  assert.deepEqual(await whoIs(cookieHeader(minted)), { status: "user", user: { entityId: "browser-check", email: null, role: "user" } });
});
