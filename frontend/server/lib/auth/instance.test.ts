// TASK-1467 slice 2: the Better Auth instance against the in-memory adapter.
// Public sign-up is off, the owner is created server-side carrying entityId,
// a password sign-in yields a session that resolves to that entityId, the
// session IP is ours (a spoofed header is ignored), and a placeholder email
// can't be verified.
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { memoryAdapter } from "better-auth/adapters/memory";
import { consentAccess } from "@/app/oauth/consent/consentAccess";
import { CLIENT_IP_HEADER, requestWithClientIp } from "./clientIp";
import { createAuthInstance, passkeyOptions, verifiesPlaceholder } from "./instance";
import { createAuthRuntime } from "./runtime";
import { DEFAULT_AUTH_SETTINGS, type AuthSettingsSnapshot } from "./settings";
import { AuthUnavailable } from "./secrets";

const ORIGIN = "https://bawthub.example.test";
const SECRET = "x".repeat(43);

const MCP = "https://mcp.example.test/mcp";
const OAUTH_TABLES = ["authOAuthClient", "authOAuthResource", "authOAuthClientResource", "authOAuthRefreshToken", "authOAuthAccessToken", "authOAuthConsent", "authOAuthClientAssertion"];

function setup(settings: AuthSettingsSnapshot = DEFAULT_AUTH_SETTINGS, peer = "203.0.113.9", mcpResources: string[] = []) {
  const db: Record<string, unknown[]> = { authUser: [], authSession: [], authAccount: [], authVerification: [], authPasskey: [] };
  for (const t of OAUTH_TABLES) db[t] = [];
  const database = memoryAdapter(db);
  let current = settings;
  const runtime = createAuthRuntime({
    deployment: { sessions: true, baseURL: ORIGIN, mcpResources },
    secret: async () => SECRET,
    settings: async () => current,
    database: () => database,
    peer: () => peer,
  });
  const app = new Hono();
  app.all("/api/auth/*", async (c) => (await runtime.getAuth()).handler(requestWithClientIp(c.req.raw, await runtime.clientIp(c))));
  app.get("/api/me", async (c) => c.json(await runtime.sessionUser(c)));
  return { db, runtime, app, setSettings: (s: AuthSettingsSnapshot) => (current = s) };
}

const json = (body: unknown, extra: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", origin: ORIGIN, ...extra },
  body: JSON.stringify(body),
});

async function createOwner(runtime: ReturnType<typeof setup>["runtime"]) {
  const auth = await runtime.getAuth();
  await auth.api.createUser({ body: { email: "owner@example.test", password: "correct horse battery", name: "Owner", role: "admin", data: { entityId: "owner" } } });
}

test("public sign-up is disabled", async () => {
  const { app } = setup();
  const res = await app.request("/api/auth/sign-up/email", json({ email: "x@example.test", password: "password123", name: "X" }));
  assert.equal(res.status, 400);
});

test("password sign-in yields a session for the owner's entityId; sign-out ends it", async () => {
  const { app, runtime, db } = setup();
  await createOwner(runtime);
  assert.equal((db.authUser[0] as { role: string }).role, "admin");

  const wrong = await app.request("/api/auth/sign-in/email", json({ email: "owner@example.test", password: "nope-nope" }));
  assert.equal(wrong.status, 401);

  const res = await app.request("/api/auth/sign-in/email", json({ email: "owner@example.test", password: "correct horse battery" }, { [CLIENT_IP_HEADER]: "10.9.9.9", "x-forwarded-for": "10.9.9.9" }));
  assert.equal(res.status, 200);
  const setCookie = res.headers.get("set-cookie") ?? "";
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  const cookie = setCookie.split(";")[0];
  // The spoofed headers lost to the socket peer.
  assert.equal((db.authSession[0] as { ipAddress: string }).ipAddress, "203.0.113.9");

  const me = await (await app.request("/api/me", { headers: { cookie } })).json();
  assert.deepEqual(me, { status: "user", user: { entityId: "owner", email: "owner@example.test", role: "admin" } });
  assert.deepEqual(await (await app.request("/api/me")).json(), { status: "none" });

  await app.request("/api/auth/sign-out", { method: "POST", headers: { cookie, origin: ORIGIN } });
  assert.deepEqual(await (await app.request("/api/me", { headers: { cookie } })).json(), { status: "none" });
});

test("a cross-origin sign-in is refused", async () => {
  const { app, runtime } = setup();
  await createOwner(runtime);
  const res = await app.request("/api/auth/sign-in/email", json({ email: "owner@example.test", password: "correct horse battery" }, { origin: "https://evil.example.test" }));
  assert.equal(res.status, 403);
});

test("password sign-in stays available as the recovery path even with passwordEnabled=false", async () => {
  const { app, runtime, setSettings } = setup(DEFAULT_AUTH_SETTINGS, "203.0.113.77"); // own IP: sign-in rate limit is per client
  await createOwner(runtime);
  setSettings({ ...DEFAULT_AUTH_SETTINGS, revision: 1, passwordEnabled: false });
  const res = await app.request("/api/auth/sign-in/email", json({ email: "owner@example.test", password: "correct horse battery" }));
  assert.equal(res.status, 200);
});

test("the hook refuses a write that is itself placeholder + verified; partial patches are left to the DB CHECK", () => {
  assert.equal(verifiesPlaceholder({ emailVerified: true, emailPlaceholder: true }), true);
  assert.equal(verifiesPlaceholder({ emailVerified: true }), false);
  assert.equal(verifiesPlaceholder({ emailVerified: true, emailPlaceholder: false }), false);
  assert.equal(verifiesPlaceholder({ name: "x" }), false);
});

test("an admin can verify a real email through the admin API", async () => {
  // Its own client IP: sign-in is rate limited per IP across this file.
  const { app, runtime, db } = setup(DEFAULT_AUTH_SETTINGS, "203.0.113.20");
  await createOwner(runtime);
  const auth = await runtime.getAuth();
  await auth.api.createUser({ body: { email: "bea@example.test", password: "password123", name: "Bea", data: { entityId: "bea" } } });
  const bea = (db.authUser as { id: string; email: string }[]).find((u) => u.email === "bea@example.test")!;
  const signIn = await app.request("/api/auth/sign-in/email", json({ email: "owner@example.test", password: "correct horse battery" }));
  assert.equal(signIn.status, 200);
  const cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0];
  const res = await app.request("/api/auth/admin/update-user", json({ userId: bea.id, data: { emailVerified: true } }, { cookie }));
  assert.equal(res.status, 200);
  assert.equal((db.authUser as { id: string; emailVerified: boolean }[]).find((u) => u.id === bea.id)!.emailVerified, true);
});

async function signIn(app: Hono, email: string, password: string) {
  const res = await app.request("/api/auth/sign-in/email", json({ email, password }));
  assert.equal(res.status, 200);
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
}

function seedPasskey(db: Record<string, unknown[]>, id: string, userId: string) {
  db.authPasskey.push({
    id, name: `key ${id}`, publicKey: "pk", userId, credentialID: `cred-${id}`, counter: 0,
    deviceType: "singleDevice", backedUp: false, transports: "internal", createdAt: new Date(),
  });
}

test("passkey options are bound to the sign-in origin's host", () => {
  assert.deepEqual(passkeyOptions(ORIGIN), {
    rpID: "bawthub.example.test",
    rpName: "BawtHub",
    origin: ORIGIN,
    schema: { passkey: { modelName: "authPasskey" } },
    registration: { requireSession: true },
  });
  assert.equal(passkeyOptions("http://localhost:5173").rpID, "localhost");
  // A configured shared domain changes the relying party id, never the origin.
  assert.equal(passkeyOptions(ORIGIN, { rpID: "example.test", origins: [ORIGIN] }).rpID, "example.test");
  assert.equal(passkeyOptions(ORIGIN, { rpID: "example.test", origins: [ORIGIN] }).origin, ORIGIN);
});

test("registering a passkey needs a session; the options name this relying party and user", async () => {
  const { app, runtime } = setup(DEFAULT_AUTH_SETTINGS, "203.0.113.30");
  await createOwner(runtime);
  const anon = await app.request("/api/auth/passkey/generate-register-options", { headers: { origin: ORIGIN } });
  assert.equal(anon.status, 401);

  const cookie = await signIn(app, "owner@example.test", "correct horse battery");
  const res = await app.request("/api/auth/passkey/generate-register-options", { headers: { cookie, origin: ORIGIN } });
  assert.equal(res.status, 200);
  const options = (await res.json()) as { rp: { id: string; name: string }; user: { name: string }; challenge: string };
  assert.deepEqual(options.rp, { id: "bawthub.example.test", name: "BawtHub" });
  assert.equal(options.user.name, "owner@example.test");
  assert.ok(options.challenge);
});

test("passkey sign-in: options are public, a forged assertion makes no session", async () => {
  const { app, db } = setup(DEFAULT_AUTH_SETTINGS, "203.0.113.31");
  const opts = await app.request("/api/auth/passkey/generate-authenticate-options", { headers: { origin: ORIGIN } });
  assert.equal(opts.status, 200);
  assert.equal(((await opts.json()) as { rpId: string }).rpId, "bawthub.example.test");
  const challengeCookie = (opts.headers.get("set-cookie") ?? "").split(";")[0];

  const forged = await app.request("/api/auth/passkey/verify-authentication", json({
    response: { id: "cred-x", rawId: "cred-x", type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: "e30", authenticatorData: "AA", signature: "AA" } },
  }, { cookie: challengeCookie }));
  assert.ok(forged.status >= 400 && forged.status < 500, `forged assertion got ${forged.status}`);
  assert.equal(db.authSession.length, 0);
});

test("a user lists and deletes only their own passkeys", async () => {
  const { app, runtime, db } = setup(DEFAULT_AUTH_SETTINGS, "203.0.113.32");
  await createOwner(runtime);
  const auth = await runtime.getAuth();
  await auth.api.createUser({ body: { email: "bea@example.test", password: "password123", name: "Bea", data: { entityId: "bea" } } });
  const users = db.authUser as { id: string; email: string }[];
  const owner = users.find((u) => u.email === "owner@example.test")!;
  const bea = users.find((u) => u.email === "bea@example.test")!;
  seedPasskey(db, "pk-owner", owner.id);
  seedPasskey(db, "pk-bea", bea.id);

  const cookie = await signIn(app, "bea@example.test", "password123");
  const list = await app.request("/api/auth/passkey/list-user-passkeys", { headers: { cookie, origin: ORIGIN } });
  assert.equal(list.status, 200);
  assert.deepEqual(((await list.json()) as { id: string }[]).map((p) => p.id), ["pk-bea"]);

  const theirs = await app.request("/api/auth/passkey/delete-passkey", json({ id: "pk-owner" }, { cookie }));
  assert.ok(theirs.status >= 400, `deleting another user's passkey got ${theirs.status}`);
  const mine = await app.request("/api/auth/passkey/delete-passkey", json({ id: "pk-bea" }, { cookie }));
  assert.equal(mine.status, 200);
  assert.deepEqual((db.authPasskey as { id: string }[]).map((p) => p.id), ["pk-owner"]);
});

test("with no secret the runtime is unavailable and no session is accepted", async () => {
  const runtime = createAuthRuntime({
    deployment: { sessions: true, baseURL: ORIGIN },
    secret: async () => { throw new AuthUnavailable("down"); },
    settings: async () => DEFAULT_AUTH_SETTINGS,
    database: () => memoryAdapter({}),
  });
  await assert.rejects(runtime.getAuth(), AuthUnavailable);
  const app = new Hono();
  app.get("/me", async (c) => c.json(await runtime.sessionUser(c)));
  assert.deepEqual(await (await app.request("/me")).json(), { status: "unavailable" });
});

test("Better Auth failing on its own database is reported as unavailable, not a crash or no-session", async () => {
  // The live 2026-10-26 failure: a stale Prisma client, so every store read
  // under Better Auth throws.
  const db: Record<string, unknown[]> = { authUser: [], authSession: [], authAccount: [], authVerification: [], authPasskey: [] };
  let broken = false;
  const memory = memoryAdapter(db);
  const database = ((options: Parameters<typeof memory>[0]) => {
    const adapter = memory(options);
    const guard = <F extends (...args: never[]) => unknown>(fn: F) =>
      ((...args: Parameters<F>) => { if (broken) throw new Error("Model authSession does not exist"); return fn(...args); }) as F;
    return { ...adapter, findOne: guard(adapter.findOne), findMany: guard(adapter.findMany) };
  }) as typeof memory;
  const runtime = createAuthRuntime({
    deployment: { sessions: true, baseURL: ORIGIN },
    secret: async () => SECRET,
    settings: async () => DEFAULT_AUTH_SETTINGS,
    database: () => database,
  });
  const app = new Hono();
  app.all("/api/auth/*", async (c) => (await runtime.getAuth()).handler(c.req.raw));
  app.get("/me", async (c) => c.json(await runtime.sessionUser(c)));
  await createOwner(runtime);
  const signIn = await app.request("/api/auth/sign-in/email", json({ email: "owner@example.test", password: "correct horse battery" }));
  const cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0];
  assert.equal(((await (await app.request("/me", { headers: { cookie } })).json()) as { status: string }).status, "user");

  broken = true;
  const logged = console.error;
  console.error = () => {};
  try {
    const res = await app.request("/me", { headers: { cookie } });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "unavailable" });
  } finally {
    console.error = logged;
  }
});

test("instances are rebuilt only when the settings revision changes", async () => {
  const { runtime, setSettings } = setup();
  const a = await runtime.getAuth();
  assert.equal(await runtime.getAuth(), a);
  setSettings({ ...DEFAULT_AUTH_SETTINGS, revision: 2 });
  assert.notEqual(await runtime.getAuth(), a);
  assert.ok(createAuthInstance);
});

test("without MCP resources there is no OAuth server", async () => {
  const { app } = setup();
  const res = await app.request("/api/auth/.well-known/oauth-authorization-server");
  assert.equal(res.status, 404);
});

test("with an MCP resource: discovery metadata and public PKCE dynamic client registration", async () => {
  const { app, db } = setup(DEFAULT_AUTH_SETTINGS, "203.0.113.9", [MCP]);
  const meta = await app.request("/api/auth/.well-known/oauth-authorization-server");
  assert.equal(meta.status, 200);
  const body = (await meta.json()) as Record<string, unknown>;
  assert.match(String(body.registration_endpoint), /\/api\/auth\/oauth2\/register$/);
  assert.match(String(body.authorization_endpoint), /\/api\/auth\/oauth2\/authorize$/);
  assert.ok((body.code_challenge_methods_supported as string[]).includes("S256"));

  const reg = await app.request("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Claude Code", redirect_uris: ["http://localhost:53682/callback"], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
  });
  const client = (await reg.json()) as Record<string, unknown>;
  assert.equal(reg.status, 201, JSON.stringify(client));
  assert.ok(client.client_id);
  assert.equal(client.client_secret, undefined);
  assert.equal(db.authOAuthClient.length, 1);
});

test("MCP OAuth flow: authorize sends a signed-out user to /login, sign-in resumes to consent, consent issues a code, PKCE exchange yields tokens", async () => {
  // Own peer address: the sign-in rate limit is shared across this file.
  const { app, runtime, db } = setup(DEFAULT_AUTH_SETTINGS, "203.0.113.77", [MCP]);
  await createOwner(runtime);
  const redirectUri = "http://localhost:53682/callback";
  const reg = await app.request("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Claude Code", redirect_uris: [redirectUri], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
  });
  const { client_id } = (await reg.json()) as { client_id: string };
  const { createHash, randomBytes } = await import("node:crypto");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({ response_type: "code", client_id, redirect_uri: redirectUri, scope: "openid offline_access mcp", state: "s1", code_challenge: challenge, code_challenge_method: "S256", resource: MCP });

  const auth1 = await app.request(`/api/auth/oauth2/authorize?${q}`);
  const login = new URL(auth1.headers.get("location") ?? "", ORIGIN);
  assert.equal(login.pathname, "/login", `status ${auth1.status}`);
  assert.ok(login.searchParams.get("sig"));
  // What oauthProviderClient sends from the /login page: its signed query.
  const oauthQuery = login.search.slice(1);

  const signIn = await app.request("/api/auth/sign-in/email", json({ email: "owner@example.test", password: "correct horse battery", oauth_query: oauthQuery }));
  const signedIn = (await signIn.json()) as { url?: string; redirect?: boolean };
  assert.equal(signIn.status, 200, JSON.stringify(signedIn));
  const cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0];
  const consent = new URL(signedIn.url ?? "", ORIGIN);
  assert.equal(consent.pathname, "/oauth/consent", JSON.stringify(signedIn));
  assert.equal(consent.searchParams.get("client_id"), client_id);

  const accepted = await app.request("/api/auth/oauth2/consent", json({ accept: true, oauth_query: consent.search.slice(1) }, { cookie }));
  const back = (await accepted.json()) as { url: string };
  assert.equal(accepted.status, 200, JSON.stringify(back));
  const callback = new URL(back.url);
  assert.equal(`${callback.origin}${callback.pathname}`, redirectUri);
  assert.equal(callback.searchParams.get("state"), "s1");
  const code = callback.searchParams.get("code");
  assert.ok(code);
  assert.equal(db.authOAuthConsent.length, 1);

  const tok = await app.request("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: code!, redirect_uri: redirectUri, client_id, code_verifier: verifier, resource: MCP }).toString(),
  });
  const tokens = (await tok.json()) as Record<string, unknown>;
  assert.equal(tok.status, 200, JSON.stringify(tokens));
  assert.ok(tokens.access_token);
  assert.ok(tokens.refresh_token);

  // The MCP server's introspection: active for this resource, naming the owner entity.
  const { introspectMcpToken } = await import("./mcpIntrospect");
  const rows = (db as unknown as { authUser: Array<{ id: string; entityId: string; banned?: boolean }> }).authUser;
  const users = { authUser: { findUnique: async ({ where }: { where: { id: string } }) => rows.find((u) => u.id === where.id) ?? null } } as never;
  const auth = await runtime.getAuth();
  const seen = await introspectMcpToken(auth, users, [MCP], String(tokens.access_token));
  assert.equal(seen.active, true, JSON.stringify(seen));
  assert.equal(seen.active && seen.entityId, "owner");
  assert.equal(seen.active && seen.clientId, client_id);
  assert.deepEqual(await introspectMcpToken(auth, users, ["https://other.example.test/mcp"], String(tokens.access_token)), { active: false });
  assert.deepEqual(await introspectMcpToken(auth, users, [MCP], "not-a-token"), { active: false });
  assert.deepEqual(await introspectMcpToken(auth, users, [MCP], String(tokens.refresh_token)), { active: false });

  // TASK-3598: the browser sign-in session ends long before the refresh token does.
  // A refresh after that must still yield a working access token, not one bound to
  // the dead session (which introspects inactive, so the client silently loses access).
  for (const s of db.authSession as Array<{ expiresAt: Date }>) s.expiresAt = new Date(Date.now() - 1000);
  const refreshed = await app.request("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: String(tokens.refresh_token), client_id, resource: MCP }).toString(),
  });
  const renewed = (await refreshed.json()) as Record<string, unknown>;
  assert.equal(refreshed.status, 200, JSON.stringify(renewed));
  const after = await introspectMcpToken(auth, users, [MCP], String(renewed.access_token));
  assert.equal(after.active, true, JSON.stringify(after));
  assert.equal(after.active && after.entityId, "owner");
});

const VOICE = "https://mcp.example.test/voice/mcp";

/** Register, sign in, consent and exchange, as a client asking for `scope` at `resource`. */
async function connectClient(peer: string, scope: string | undefined, resource: string | undefined) {
  const { app, runtime, db } = setup(DEFAULT_AUTH_SETTINGS, peer, [MCP]);
  await createOwner(runtime);
  const redirectUri = "https://assistant.example.test/callback";
  const form = (body: Record<string, string>) => app.request("/api/auth/oauth2/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString(),
  });
  const named = (r: string | undefined): Record<string, string> => (r ? { resource: r } : {});
  const reg = await app.request("/api/auth/oauth2/register", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Assistant", redirect_uris: [redirectUri], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
  });
  const { client_id } = (await reg.json()) as { client_id: string };
  const { createHash, randomBytes } = await import("node:crypto");
  const verifier = randomBytes(32).toString("base64url");
  const q = new URLSearchParams({
    response_type: "code", client_id, redirect_uri: redirectUri, state: "s1", ...(scope ? { scope } : {}), ...named(resource),
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  });
  const auth1 = await app.request(`/api/auth/oauth2/authorize?${q}`);
  const login = new URL(auth1.headers.get("location") ?? "", ORIGIN);
  const signedIn = await app.request("/api/auth/sign-in/email", json({ email: "owner@example.test", password: "correct horse battery", oauth_query: login.search.slice(1) }));
  const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0];
  const consent = new URL(((await signedIn.json()) as { url: string }).url, ORIGIN);
  const shown = consentAccess(consent.searchParams);
  const accepted = await app.request("/api/auth/oauth2/consent", json({ accept: true, scope: shown.scopes.join(" "), oauth_query: consent.search.slice(1) }, { cookie }));
  const code = new URL(((await accepted.json()) as { url: string }).url).searchParams.get("code")!;
  const tok = await form({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id, code_verifier: verifier, ...named(resource) });
  const tokens = (await tok.json()) as { access_token: string; refresh_token: string; scope: string };
  assert.equal(tok.status, 200, JSON.stringify(tokens));

  const { introspectMcpToken } = await import("./mcpIntrospect");
  const rows = (db as unknown as { authUser: Array<{ id: string; entityId: string }> }).authUser;
  const users = { authUser: { findUnique: async ({ where }: { where: { id: string } }) => rows.find((u) => u.id === where.id) ?? null } } as never;
  const auth = await runtime.getAuth();
  return {
    tokens,
    shown,
    /** The resource the MCP server would accept this token for; null when none. */
    goodFor: async (token: string) => {
      const seen = await introspectMcpToken(auth, users, [MCP], token);
      return seen.active ? seen.resource : null;
    },
    refresh: async (r: string | undefined) => {
      const res = await form({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id, ...named(r) });
      return { status: res.status, body: (await res.json()) as { access_token?: string } };
    },
  };
}

test("a voice client's token is good for the voice tools and survives a refresh", async () => {
  const c = await connectClient("203.0.113.81", "voice offline_access", VOICE);
  assert.equal(await c.goodFor(c.tokens.access_token), VOICE);
  const again = await c.refresh(VOICE);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(await c.goodFor(String(again.body.access_token)), VOICE);
});

test("a voice client can't refresh its way to the full tools", async () => {
  const c = await connectClient("203.0.113.82", "voice offline_access", VOICE);
  const widened = await c.refresh(MCP);
  assert.notEqual(await c.goodFor(String(widened.body.access_token ?? "")), MCP);
});

test("a voice client that signed in without naming a resource still can't reach the full tools", async () => {
  const c = await connectClient("203.0.113.83", "voice offline_access", undefined);
  assert.equal(await c.goodFor(c.tokens.access_token), null);
  const widened = await c.refresh(MCP);
  assert.notEqual(await c.goodFor(String(widened.body.access_token ?? "")), MCP);
});

test("a client that asks for every scope at the voice address is shown, and gets, only the voice tools", async () => {
  const c = await connectClient("203.0.113.84", undefined, VOICE);
  assert.equal(c.shown.voiceOnly, true);
  assert.deepEqual(c.shown.scopes, ["openid", "profile", "offline_access", "voice"]);
  assert.deepEqual(c.tokens.scope.split(" ").sort(), [...c.shown.scopes].sort());
  assert.equal(await c.goodFor(c.tokens.access_token), VOICE);
});

test("a client that asks for every scope at the full address is shown full access", async () => {
  const c = await connectClient("203.0.113.85", undefined, MCP);
  assert.equal(c.shown.voiceOnly, false);
  assert.ok(c.shown.scopes.includes("mcp"));
  assert.equal(await c.goodFor(c.tokens.access_token), MCP);
});
