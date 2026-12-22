import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthRuntime } from "../lib/auth/runtime";
import { DEFAULT_AUTH_SETTINGS } from "../lib/auth/settings";
import { HOME_SESSION_AGENT, HOME_SESSION_TTL_S } from "../lib/auth/homeNetwork";
import { ENROLL_SESSION_AGENT, mintShortSession } from "../lib/auth/browserCheck";
import { createHomeNetworkRoutes } from "./home-network";

const ORIGIN = "https://hub.home.example.test";
const CONFIG = { enabled: true, cidrs: ["192.168.40.0/24"], excludedUserIds: [] as string[], allowedHosts: ["hub.home.example.test"] };
const USERS = "/api/auth/home-network/users";
const SIGNIN = "/api/auth/sign-in/home-network";
const SETTINGS = "/api/auth/home-network/settings";

async function setup(sessions = true, enroll = false) {
  const memory: Record<string, Record<string, unknown>[]> = {
    authUser: [], authSession: [], authAccount: [], authVerification: [], authPasskey: [],
  };
  let peer: string | null = "192.168.40.20";
  let down = false;
  let cachedProxies: string[] | null = null;
  let writes = 0;
  let published = 0;
  const row = {
    revision: 1, passwordEnabled: true, trustedProxies: [] as string[], oidcProviders: [],
    homeNetwork: { ...CONFIG, excludedUserIds: [] } as unknown,
  };
  const database = memoryAdapter(memory);
  const runtime = createAuthRuntime({
    deployment: sessions ? { sessions: true, baseURL: ORIGIN, ...(enroll ? { enroll: true as const } : {}) } : { sessions: false },
    secret: async () => "s".repeat(43),
    settings: async () => ({ ...DEFAULT_AUTH_SETTINGS, trustedProxies: cachedProxies ?? row.trustedProxies }),
    database: () => database, peer: () => peer,
  });
  const auth = sessions ? await runtime.getAuth() : null;
  const db = {
    authSettings: {
      findUnique: async () => { if (down) throw new Error("private DB failure"); return row; },
      upsert: async () => row,
      updateMany: async ({ where, data }: { where: { revision?: number }; data: Record<string, unknown> }) => {
        if (where.revision !== undefined && where.revision !== row.revision) return { count: 0 };
        writes++;
        Object.assign(row, data, { revision: row.revision + 1 });
        return { count: 1 };
      },
    },
    authUser: {
      findMany: async () => memory.authUser,
      findUnique: async ({ where }: { where: { id: string } }) => memory.authUser.find((user) => user.id === where.id) ?? null,
    },
  } as unknown as Pick<PrismaClient, "authSettings" | "authUser">;
  const app = new Hono();
  app.route("/", createHomeNetworkRoutes(runtime, () => db, Date.now, async () => { published++; }, () => peer));
  app.get("/api/me", async (c) => c.json(await runtime.sessionUser(c)));
  app.all("/api/auth/*", async (c) => (await runtime.getAuth()).handler(c.req.raw));
  async function user(entityId = "resident", patch: Record<string, unknown> = {}) {
    const ctx = await auth!.$context;
    return ctx.internalAdapter.createUser({
      name: "Home resident", email: `${entityId}@example.test`, entityId,
      emailPlaceholder: false, emailVerified: true, role: "user", ...patch,
    }, { method: "admin" });
  }
  const headers = { host: new URL(ORIGIN).host, origin: ORIGIN, "content-type": "application/json" };
  function request(path: string, body?: unknown, extra: Record<string, string> = {}) {
    return app.request(`${ORIGIN}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...headers, ...extra }, body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  return { app, memory, runtime, row, auth, user, request, headers,
    peer: (value: string | null) => { peer = value; }, down: () => { down = true; },
    cacheProxies: (value: string[]) => { cachedProxies = value; }, writes: () => writes, published: () => published };
}

test("home method is unavailable with sessions off and in enrollment-only mode", async () => {
  for (const f of [await setup(false), await setup(true, true)]) {
    assert.equal((await f.request(USERS)).status, 404);
    assert.equal((await f.request(SIGNIN, { userId: "any" })).status, 404);
    assert.equal((await f.request(SETTINGS)).status, 404);
  }
});

test("discovery shows only eligible names and IDs, never admin/banned/excluded/reserved users", async () => {
  const f = await setup();
  const resident = await f.user();
  await f.user("owner", { role: "admin" });
  await f.user("browser-check");
  await f.user("banned", { banned: true, banExpires: new Date(Date.now() + 60_000) });
  const excluded = await f.user("excluded");
  f.row.homeNetwork = { ...CONFIG, excludedUserIds: [excluded.id] };
  const res = await f.request(USERS);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { users: [{ id: resident.id, name: resident.name }] });
  f.row.homeNetwork = null;
  assert.deepEqual(await (await f.request(USERS)).json(), { users: [] });
});

test("POST rechecks eligibility and uniformly refuses unknown, banned, excluded, admin and reserved identities", async () => {
  const f = await setup();
  const resident = await f.user();
  assert.equal((await f.request(USERS)).status, 200);
  for (const patch of [
    { role: "admin", banned: false }, { role: "user", banned: true, banExpires: null },
    { role: "user", banned: false, entityId: "browser-check" },
  ]) {
    Object.assign(f.memory.authUser[0], patch);
    const res = await f.request(SIGNIN, { userId: resident.id });
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: "Home-network sign-in unavailable" });
  }
  Object.assign(f.memory.authUser[0], { role: "user", banned: false, entityId: "resident" });
  f.row.homeNetwork = { ...CONFIG, excludedUserIds: [resident.id] };
  for (const id of [resident.id, "unknown"]) assert.equal((await f.request(SIGNIN, { userId: id })).status, 403);
  assert.equal(f.memory.authSession.length, 0);
});

test("only a same-origin real admin session changes the database-wide settings", async () => {
  const f = await setup();
  const payload = { homeNetwork: CONFIG, trustedProxies: ["192.0.2.10/32"] };
  const put = (cookie = "", origin = ORIGIN, body: unknown = payload) => f.app.request(`${ORIGIN}${SETTINGS}`, {
    method: "PUT", headers: { ...f.headers, cookie, origin, authorization: "Bearer not-a-session", "remote-user": "admin" },
    body: JSON.stringify(body),
  });
  assert.equal((await put()).status, 401);
  const resident = await f.user();
  const residentSession = await mintShortSession(f.auth!, resident.id, new Date(Date.now() + 60_000), HOME_SESSION_AGENT);
  const cookie = (cookies: typeof residentSession.cookies) => cookies.map((k) => `${k.name}=${k.value}`).join("; ");
  assert.equal((await put(cookie(residentSession.cookies))).status, 403);
  const owner = await f.user("owner", { role: "admin" });
  const ownerSession = await mintShortSession(f.auth!, owner.id, new Date(Date.now() + 60_000), ENROLL_SESSION_AGENT);
  const adminCookie = cookie(ownerSession.cookies);
  assert.equal((await put(adminCookie, "https://evil.example.test")).status, 403);
  for (const body of [
    { ...payload, homeNetwork: { ...CONFIG, cidrs: ["0.0.0.0/0"] } },
    { ...payload, homeNetwork: { ...CONFIG, allowedHosts: ["*.example.test"] } },
    { ...payload, trustedProxies: ["invalid"] },
  ]) assert.equal((await put(adminCookie, ORIGIN, body)).status, 400);
  assert.equal(f.writes(), 0);
  const response = await put(adminCookie);
  assert.equal(response.status, 200);
  const saved = await response.json() as { scope: string; authority: string; homeNetwork: typeof CONFIG; revision: number };
  assert.equal(saved.scope, "database");
  assert.equal(saved.authority, "hub.home.example.test");
  assert.deepEqual(saved.homeNetwork, CONFIG);
  assert.equal(saved.revision, 2);
  assert.equal(f.writes(), 1);
  const read = await f.request(SETTINGS, undefined, { cookie: adminCookie });
  assert.equal(read.status, 200);
  const settings = await read.json() as { scope: string; people: unknown; request: unknown };
  assert.equal(settings.scope, "database");
  assert.deepEqual(settings.people, [
    { id: resident.id, name: resident.name, admin: false }, { id: owner.id, name: owner.name, admin: true },
  ]);
  assert.equal(f.published(), 1);
  assert.equal((await put(adminCookie, ORIGIN, { ...payload, expectedRevision: 1 })).status, 409);
  assert.equal(f.writes(), 1);
  assert.equal((await put(adminCookie, ORIGIN, { ...payload, expectedRevision: 2 })).status, 200);
  f.peer("192.0.2.10");
  const proxied = await f.request(SETTINGS, undefined, { cookie: adminCookie, "x-forwarded-for": "192.168.40.20, 10.0.0.2" });
  assert.deepEqual((await proxied.json() as { request: unknown }).request,
    { clientIp: "10.0.0.2", hops: ["192.168.40.20", "10.0.0.2", "192.0.2.10"], throughEdge: false });
});

test("socket-first trust resists direct spoofing, untrusted hops and a private-address public edge", async () => {
  const f = await setup();
  const resident = await f.user();
  const denied = async (extra: Record<string, string> = {}) => {
    assert.deepEqual(await (await f.request(USERS, undefined, extra)).json(), { users: [] });
    assert.equal((await f.request(SIGNIN, { userId: resident.id }, extra)).status, 403);
  };
  f.peer("203.0.113.30");
  await denied({ "x-forwarded-for": "192.168.40.20", "x-bawthub-client-ip": "192.168.40.20" });
  f.peer("192.0.2.10");
  f.row.trustedProxies = ["192.0.2.10/32"];
  await denied({ "x-forwarded-for": "192.168.40.20, 198.51.100.4" });
  // A tunnel sits inside the allowed CIDR. Its public Host must still fail,
  // whether the tunnel peer is trusted or not; XFH cannot replace Host.
  for (const trusted of [[], ["192.168.40.30/32"]]) {
    f.row.trustedProxies = trusted;
    f.peer("192.168.40.30");
    await denied({ host: "public.example.test", "x-forwarded-host": new URL(ORIGIN).host });
    await denied({ "cf-ray": "", "x-forwarded-for": "192.168.40.20" });
  }
  // A trusted proxy inside the home range that forwards no device address.
  f.row.trustedProxies = ["192.168.40.30/32"];
  await denied();
  await denied({ "x-forwarded-for": "192.168.40.30" });
  f.peer(null);
  await denied();
  assert.equal(f.memory.authSession.length, 0);
});

test("removing a trusted proxy takes effect at once, while the runtime still has it cached", async () => {
  const f = await setup();
  const resident = await f.user();
  // One proxy outside the home range, one inside it.
  for (const proxy of ["192.0.2.10", "192.168.40.30"]) {
    const forwarded = { "x-forwarded-for": "192.168.40.20" };
    f.peer(proxy);
    f.row.trustedProxies = [`${proxy}/32`];
    f.cacheProxies([`${proxy}/32`]);
    assert.equal((await (await f.request(USERS, undefined, forwarded)).json() as { users: unknown[] }).users.length, 1);
    f.row.trustedProxies = [];
    assert.deepEqual(await (await f.request(USERS, undefined, forwarded)).json(), { users: [] });
    assert.equal((await f.request(SIGNIN, { userId: resident.id }, forwarded)).status, 403);
  }
  // An unknown forwarder behind a trusted one, both inside the home range.
  f.row.trustedProxies = ["192.168.40.30/32"];
  assert.equal((await f.request(SIGNIN, { userId: resident.id }, { "x-forwarded-for": "203.0.113.5, 192.168.40.31" })).status, 403);
  assert.equal(f.memory.authSession.length, 0);
});

test("genuine trusted proxy chains work and POST rejects cross-origin or missing Origin", async () => {
  const f = await setup();
  const resident = await f.user();
  f.peer("192.0.2.10");
  f.row.trustedProxies = ["192.0.2.10/32", "192.0.2.11/32"];
  assert.deepEqual(await (await f.request(USERS, undefined, { "x-forwarded-for": "192.168.40.20, 192.0.2.11" })).json(),
    { users: [{ id: resident.id, name: resident.name }] });
  for (const origin of ["https://evil.example.test", "null", ""]) {
    assert.equal((await f.request(SIGNIN, { userId: resident.id }, {
      origin, "x-forwarded-for": "192.168.40.20",
    })).status, 403);
  }
  assert.equal((await f.app.request(`${ORIGIN}${SIGNIN}`, {
    method: "POST", headers: { host: new URL(ORIGIN).host, "content-type": "application/json", "x-forwarded-for": "192.168.40.20" },
    body: JSON.stringify({ userId: resident.id }),
  })).status, 403);
  assert.equal(f.memory.authSession.length, 0);
});

test("real home session resolves the chosen user and cannot extend its cap with token cookie alone", async () => {
  const f = await setup();
  const user = await f.user("expired-ban", { banned: true, banExpires: new Date(Date.now() - 1000) });
  const before = Date.now();
  const response = await f.request(SIGNIN, { userId: user.id });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(f.memory.authSession.length, 1);
  const created = f.memory.authSession[0];
  assert.equal(created.userAgent, HOME_SESSION_AGENT);
  const cap = new Date(created.expiresAt as string).valueOf();
  assert.ok(cap >= before + HOME_SESSION_TTL_S * 1000 && cap <= Date.now() + HOME_SESSION_TTL_S * 1000);
  const tokenOnly = response.headers.getSetCookie()[0].split(";")[0];
  assert.match(response.headers.getSetCookie()[0], /HttpOnly/);
  const lookup = await (await f.request("/api/me", undefined, { cookie: tokenOnly })).json() as { status: string; user: { entityId: string } };
  assert.equal(lookup.status, "user");
  assert.equal(lookup.user.entityId, "expired-ban");
  const refreshed = await f.request("/api/auth/get-session", undefined, { cookie: tokenOnly });
  assert.equal(refreshed.status, 200);
  assert.ok(new Date(f.memory.authSession[0].expiresAt as string).valueOf() <= cap);
  const body = await refreshed.json() as { session: { expiresAt: string } };
  assert.ok(new Date(body.session.expiresAt).valueOf() <= cap);
  f.memory.authSession[0].expiresAt = new Date(Date.now() - 1000);
  assert.equal((await (await f.request("/api/me", undefined, { cookie: tokenOnly })).json() as { status: string }).status, "none");
});

test("settings outage fails unavailable without leaking diagnostics or creating sessions", async () => {
  const f = await setup();
  const user = await f.user();
  f.down();
  for (const response of [await f.request(USERS), await f.request(SIGNIN, { userId: user.id })]) {
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /private/);
  }
  assert.equal(f.memory.authSession.length, 0);
});
