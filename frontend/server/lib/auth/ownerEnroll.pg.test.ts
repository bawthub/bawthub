// TASK-2426: owner adoption and one-use enroll links against real PostgreSQL
// and Better Auth. The adopted owner has no password; an enroll session comes
// only from a link (works once, expires, enroll mode only) or the trusted-proxy
// enroll POST. Untrusted identity headers can't mint one.
// Needs TENANT_PG_TEST_URL on a THROWAWAY cluster (pgTestDatabase.ts).
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";
import type * as OwnerEnroll from "./ownerEnroll";
import type { AuthRuntime, AuthRuntimeDeps } from "./runtime";
import type { BootstrapDeps } from "./bootstrap";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let OE: typeof OwnerEnroll;
let makeRuntime: (deployment: AuthRuntimeDeps["deployment"], peer?: string) => AuthRuntime;
let createAuthRoutes: typeof import("../../routes/auth").createAuthRoutes;
let enrollRuntime: AuthRuntime;

const ORIGIN = "https://bawthub.example.test";
const OWNER = "operator";
const profileExists = async (id: string) => id === OWNER || id === "other";

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t2426e");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../prisma"));
  OE = await import("./ownerEnroll");
  ({ createAuthRoutes } = await import("../../routes/auth"));
  const { createAuthRuntime } = await import("./runtime");
  const { prismaDatabase } = await import("./instance");
  const { DEFAULT_AUTH_SETTINGS } = await import("./settings");
  makeRuntime = (deployment, peer = "203.0.113.9") => createAuthRuntime({
    deployment,
    secret: async () => "q".repeat(43),
    settings: async () => DEFAULT_AUTH_SETTINGS,
    database: () => prismaDatabase(prisma),
    peer: () => peer,
  });
  enrollRuntime = makeRuntime({ sessions: true, baseURL: ORIGIN, enroll: true });
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

beforeEach(async () => {
  if (skip) return;
  await db!.raw.query(`TRUNCATE "AuthBootstrap", "AuthSession", "AuthAccount", "AuthPasskey", "AuthVerification", "AuthUser" CASCADE`);
});

const adopt = (entityId = OWNER) => enrollRuntime.getAuth().then((auth) => OE.adoptOwner(auth, prisma, { entityId, name: "Operator", profileExists }));

function routes(rt: AuthRuntime) {
  const app = new Hono();
  app.route("/", createAuthRoutes(rt, () => ({ db: prisma }) as unknown as BootstrapDeps));
  return app;
}

/** The signed-in user these Set-Cookie headers carry, as the app's guard sees it. */
async function whoIs(rt: AuthRuntime, setCookies: string[]) {
  const cookie = setCookies.map((h) => h.split(";")[0]).join("; ");
  const app = new Hono();
  app.get("/who", async (c) => c.json(await rt.sessionUser(c)));
  return (await app.request("/who", { headers: { cookie } })).json() as Promise<{ status: string }>;
}

const tokenOf = (url: string) => new URL(url).searchParams.get("t")!;

test("adopt binds the existing profile as a password-less admin owner and completes setup", { skip }, async () => {
  assert.deepEqual(await adopt(), { entityId: OWNER, created: true });
  const { rows } = await db!.raw.query(
    `SELECT u.role, u."emailPlaceholder", u."emailVerified",
            (SELECT count(*)::int FROM "AuthAccount" a WHERE a."userId" = u.id) AS accounts,
            (SELECT state::text FROM "AuthBootstrap" WHERE id = 'owner') AS setup,
            (SELECT "entityId" FROM "AuthBootstrap" WHERE id = 'owner') AS setup_owner
       FROM "AuthUser" u WHERE u."entityId" = $1`, [OWNER],
  );
  assert.deepEqual(rows, [{ role: "admin", emailPlaceholder: true, emailVerified: false, accounts: 0, setup: "done", setup_owner: OWNER }]);
  // Idempotent for the same owner; refused for another or for a missing profile.
  assert.deepEqual(await adopt(), { entityId: OWNER, created: false });
  await assert.rejects(adopt("other"), /already done for operator/);
  await db!.raw.query(`TRUNCATE "AuthBootstrap", "AuthUser" CASCADE`);
  await assert.rejects(adopt("ghost"), /No user profile/);
  await assert.rejects(adopt("browser-check"), /not a valid user id/);
});

test("adopt refuses while a first-run setup claim is in progress", { skip }, async () => {
  await prisma.authBootstrap.create({ data: { id: "owner", state: "claimed", entityId: "someone", codeHash: "h", claimedAt: new Date() } });
  await assert.rejects(adopt(), /in progress/);
});

test("a link signs in as the owner once, for a short unrefreshed session", { skip }, async () => {
  await adopt();
  const { urls } = await OE.issueEnrollLinks(prisma, ORIGIN, 2);
  assert.equal(urls.length, 2);
  assert.ok(urls.every((u) => u.startsWith(`${ORIGIN}/api/auth/enroll?t=`)));
  const stored = await prisma.authVerification.findMany({ where: { identifier: OE.ENROLL_IDENTIFIER } });
  assert.equal(stored.length, 2);
  assert.ok(stored.every((v) => !urls.some((u) => u.includes(v.value))), "only hashes are stored");

  const app = routes(enrollRuntime);
  const res = await app.request(`/api/auth/enroll?t=${encodeURIComponent(tokenOf(urls[0]))}`);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), OE.ENROLL_LANDING_PATH);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  const cookies = res.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.deepEqual(await whoIs(enrollRuntime, cookies), { status: "user", user: { entityId: OWNER, email: null, role: "admin", short: true } });
  const { rows } = await db!.raw.query(`SELECT "userAgent", extract(epoch FROM "expiresAt" - now())::int AS ttl FROM "AuthSession"`);
  assert.equal(rows[0].userAgent, "owner-enroll-link");
  assert.ok(rows[0].ttl <= OE.ENROLL_SESSION_TTL_S && rows[0].ttl > OE.ENROLL_SESSION_TTL_S - 60);

  // Spent: the same link again is refused and mints nothing.
  const again = await app.request(`/api/auth/enroll?t=${encodeURIComponent(tokenOf(urls[0]))}`);
  assert.equal(again.status, 400);
  assert.deepEqual(again.headers.getSetCookie(), []);
  assert.equal(await prisma.authSession.count(), 1);
  // The second link is independent.
  assert.equal((await app.request(`/api/auth/enroll?t=${encodeURIComponent(tokenOf(urls[1]))}`)).status, 303);
});

test("concurrent redemptions of one link mint exactly one session", { skip }, async () => {
  await adopt();
  const { urls } = await OE.issueEnrollLinks(prisma, ORIGIN, 1);
  const app = routes(enrollRuntime);
  const results = await Promise.all(Array.from({ length: 5 }, () => app.request(`/api/auth/enroll?t=${encodeURIComponent(tokenOf(urls[0]))}`)));
  assert.deepEqual(results.map((r) => r.status).sort(), [303, 400, 400, 400, 400]);
  assert.equal(await prisma.authSession.count(), 1);
});

test("expired, unknown and empty links are refused", { skip }, async () => {
  await adopt();
  const past = () => new Date(Date.now() - (OE.ENROLL_LINK_TTL_S + 1) * 1000);
  const { urls } = await OE.issueEnrollLinks(prisma, ORIGIN, 1, past);
  const app = routes(enrollRuntime);
  for (const t of [tokenOf(urls[0]), "x".repeat(43), ""]) {
    const res = await app.request(`/api/auth/enroll?t=${encodeURIComponent(t)}`);
    assert.equal(res.status, 400, t);
    assert.deepEqual(res.headers.getSetCookie(), []);
  }
  assert.equal(await prisma.authSession.count(), 0);
});

test("untrusted identity headers never mint a session at the link route", { skip }, async () => {
  await adopt();
  await OE.issueEnrollLinks(prisma, ORIGIN, 1);
  const app = routes(enrollRuntime);
  const forged = {
    "x-user-id": OWNER, "x-entity-id": OWNER, "x-bawthub-user": OWNER, "x-forwarded-user": OWNER,
    "x-forwarded-email": "owner@example.test", "remote-user": OWNER, "x-forwarded-for": "127.0.0.1",
  };
  const res = await app.request("/api/auth/enroll", { headers: forged });
  assert.equal(res.status, 400);
  assert.deepEqual(res.headers.getSetCookie(), []);
  assert.equal(await prisma.authSession.count(), 0);
  // The adopted owner has no password, so password sign-in can't stand in either.
  const signIn = await app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { ...forged, "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email: `${OWNER}@owner.bawthub.invalid`, password: "anything-at-all" }),
  });
  assert.notEqual(signIn.status, 200);
  assert.equal(await prisma.authSession.count(), 0);
});

test("links are redeemed only in enroll mode, and issued only for an adopted owner", { skip }, async () => {
  await assert.rejects(OE.issueEnrollLinks(prisma, ORIGIN, 1), /No owner/);
  await adopt();
  await assert.rejects(OE.issueEnrollLinks(prisma, ORIGIN, 0), /Issue 1/);
  await assert.rejects(OE.issueEnrollLinks(prisma, ORIGIN, 6), /Issue 1/);
  const { urls } = await OE.issueEnrollLinks(prisma, ORIGIN, 1);
  const on = makeRuntime({ sessions: true, baseURL: ORIGIN });
  assert.equal((await routes(on).request(`/api/auth/enroll?t=${encodeURIComponent(tokenOf(urls[0]))}`)).status, 404);
  assert.equal((await routes(makeRuntime({ sessions: false })).request(`/api/auth/enroll?t=${encodeURIComponent(tokenOf(urls[0]))}`)).status, 404);
  assert.equal(await prisma.authSession.count(), 0);
  // Revocation drops unused links.
  assert.equal(await OE.revokeEnrollLinks(prisma), 1);
  assert.equal((await routes(enrollRuntime).request(`/api/auth/enroll?t=${encodeURIComponent(tokenOf(urls[0]))}`)).status, 400);
});

test("the passkey inventory lists and removes only the owner's passkeys", { skip }, async () => {
  await adopt();
  const owner = await prisma.authUser.findUniqueOrThrow({ where: { entityId: OWNER } });
  const auth = await enrollRuntime.getAuth();
  const ctx = await auth.$context;
  const other = await ctx.internalAdapter.createUser({ name: "Other", email: "other@example.test", entityId: "other", role: "user" }, { method: "admin" });
  const key = (id: string, userId: string, name: string) => ({ id, name, publicKey: "pk", userId, credentialID: `cred-${id}`, counter: 0, deviceType: "multiDevice", backedUp: true });
  await prisma.authPasskey.createMany({ data: [key("p1", owner.id, "Phone"), key("p2", owner.id, "Desktop"), key("p3", other.id, "Theirs")] });

  const inventory = await OE.ownerPasskeys(prisma);
  assert.equal(inventory.entityId, OWNER);
  assert.deepEqual(inventory.passkeys.map((p) => p.name).sort(), ["Desktop", "Phone"]);
  assert.equal(await OE.removeOwnerPasskey(prisma, "p3"), false, "another user's passkey is out of reach");
  assert.equal(await OE.removeOwnerPasskey(prisma, "p1"), true);
  assert.deepEqual((await OE.ownerPasskeys(prisma)).passkeys.map((p) => p.id), ["p2"]);
  assert.equal(await prisma.authPasskey.count(), 2);
});

// ── First passkey behind a trusted identity proxy (no link) ──────────────

const PROXY_SECRET = "p".repeat(40);

async function proxyEnroll(rt: AuthRuntime, headers: Record<string, string>, trusted: boolean) {
  const prior = { ...process.env };
  process.env.BAWTHUB_IDENTITY_PROXY_SECRET = PROXY_SECRET;
  process.env.BAWTHUB_IDENTITY_HEADERS = trusted ? "trusted" : "untrusted";
  try {
    return await routes(rt).request(OE.ENROLL_PROXY_PATH, { method: "POST", headers: { "x-bawthub-proxy-secret": PROXY_SECRET, ...headers } });
  } finally {
    process.env = prior;
  }
}

test("a proxy-verified owner with no passkey gets a short enroll session", { skip }, async () => {
  await adopt();
  const res = await proxyEnroll(enrollRuntime, { origin: ORIGIN, "x-forwarded-email": OWNER }, true);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const cookies = res.headers.getSetCookie();
  assert.deepEqual(await whoIs(enrollRuntime, cookies), { status: "user", user: { entityId: OWNER, email: null, role: "admin", short: true } });
  const { rows } = await db!.raw.query(`SELECT "userAgent", extract(epoch FROM "expiresAt" - now())::int AS ttl FROM "AuthSession"`);
  assert.equal(rows[0].userAgent, "owner-enroll-link");
  assert.ok(rows[0].ttl <= OE.ENROLL_SESSION_TTL_S);
});

test("the proxy bootstrap refuses untrusted headers, other users, cross-origin and non-enroll modes; it allows another passkey", { skip }, async () => {
  await adopt();
  const ok = { origin: ORIGIN, "x-forwarded-email": OWNER };
  // Untrusted deployment (dev LAN): the route does not exist, whatever is forged.
  const forged = { ...ok, "x-forwarded-user": OWNER, "x-bawthub-subject": OWNER, cookie: `bawthub-subject=${OWNER}` };
  assert.equal((await proxyEnroll(enrollRuntime, forged, false)).status, 404);
  // Trusted, but no identity, another user, or a foreign/missing origin.
  assert.equal((await proxyEnroll(enrollRuntime, { origin: ORIGIN }, true)).status, 403);
  assert.equal((await proxyEnroll(enrollRuntime, { origin: ORIGIN, "x-forwarded-email": "other" }, true)).status, 403);
  assert.equal((await proxyEnroll(enrollRuntime, { ...ok, origin: "https://evil.example.test" }, true)).status, 403);
  assert.equal((await proxyEnroll(enrollRuntime, { "x-forwarded-email": OWNER }, true)).status, 403);
  // The picker never counts as proxy identity.
  assert.equal((await proxyEnroll(enrollRuntime, { origin: ORIGIN, "x-bawthub-subject": OWNER, cookie: `bawthub-subject=${OWNER}` }, true)).status, 403);
  // Sessions on or off: no route.
  assert.equal((await proxyEnroll(makeRuntime({ sessions: true, baseURL: ORIGIN }), ok, true)).status, 404);
  assert.equal((await proxyEnroll(makeRuntime({ sessions: false }), ok, true)).status, 404);
  assert.equal(await prisma.authSession.count(), 0);
  // With a passkey already, the verified owner may still add another while
  // headers are trusted (TASK-2544).
  const owner = await prisma.authUser.findUniqueOrThrow({ where: { entityId: OWNER } });
  await prisma.authPasskey.create({ data: { id: "p1", name: "Phone", publicKey: "pk", userId: owner.id, credentialID: "cred-p1", counter: 0, deviceType: "multiDevice", backedUp: true } });
  const again = await proxyEnroll(enrollRuntime, ok, true);
  assert.equal(again.status, 200);
  assert.equal(await prisma.authSession.count(), 1);
});

test("a locked-out owner sets a new password: the old one and every session stop working, passkeys stay", { skip }, async () => {
  await adopt();
  // Its own address: sign-in attempts are rate limited per address, across tests.
  const rt = makeRuntime({ sessions: true, baseURL: ORIGIN }, "203.0.113.10");
  const app = routes(rt);
  const owner = await prisma.authUser.findUniqueOrThrow({ where: { entityId: OWNER } });
  await prisma.authPasskey.create({ data: { id: "p1", name: "Phone", publicKey: "pk", userId: owner.id, credentialID: "cred-p1", counter: 0, deviceType: "multiDevice", backedUp: true } });
  const signIn = (password: string) => app.request("/api/auth/sign-in/email", {
    method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ email: owner.email, password }),
  });

  // An adopted owner has no password account: the first call creates it.
  assert.deepEqual(await OE.setOwnerPassword(prisma, "first-password"), { entityId: OWNER, email: owner.email });
  const first = await signIn("first-password");
  assert.equal(first.status, 200);
  const cookies = first.headers.getSetCookie();
  assert.equal((await whoIs(rt, cookies)).status, "user");

  await OE.setOwnerPassword(prisma, "second-password");
  assert.notEqual((await whoIs(rt, cookies)).status, "user");
  assert.equal((await signIn("first-password")).status, 401);
  assert.equal((await signIn("second-password")).status, 200);
  assert.equal(await prisma.authAccount.count(), 1);
  assert.equal(await prisma.authPasskey.count(), 1);
});

test("resets at the same moment leave one password account", { skip }, async () => {
  await adopt();
  await Promise.all(["password-one", "password-two", "password-three"].map((password) => OE.setOwnerPassword(prisma, password)));
  assert.equal(await prisma.authAccount.count(), 1);
});

test("a refused password or a missing owner changes nothing", { skip }, async () => {
  await assert.rejects(OE.setOwnerPassword(prisma, "long-enough"), OE.EnrollError);
  await adopt();
  await assert.rejects(OE.setOwnerPassword(prisma, "short"), /8–128/);
  await assert.rejects(OE.setOwnerPassword(prisma, "x".repeat(129)), /8–128/);
  assert.equal(await prisma.authAccount.count(), 0);
});

test("the proxy bootstrap needs an adopted owner", { skip }, async () => {
  assert.equal((await proxyEnroll(enrollRuntime, { origin: ORIGIN, "x-forwarded-email": OWNER }, true)).status, 403);
  assert.equal(await prisma.authSession.count(), 0);
});
