import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { Hono } from "hono";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthInstance } from "./instance";
import { DEFAULT_AUTH_SETTINGS } from "./settings";
import { oidcOptions, parseOidcProviders } from "./oidc";
import { googleProvider } from "./google";
import { requestWithClientIp } from "./clientIp";

const ORIGIN = "https://bawthub.example.test";
const ISSUER = "https://idp.example.test";
const PROVIDER = { providerId: "authelia", displayName: "Authelia", discoveryUrl: `${ISSUER}/.well-known/openid-configuration`, clientId: "fixture-client" };
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: "jwk" }), kid: "test-key", alg: "RS256", use: "sig" };
let peer = 50;

function jwt(payload: Record<string, unknown>) {
  const parts = [Buffer.from(JSON.stringify({ alg: "RS256", kid: "test-key" })).toString("base64url"), Buffer.from(JSON.stringify(payload)).toString("base64url")];
  const data = parts.join(".");
  return `${data}.${sign("RSA-SHA256", Buffer.from(data), keys.privateKey).toString("base64url")}`;
}
const cookies = (res: Response) => res.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
const json = (body: unknown, cookie = "") => ({ method: "POST", headers: { origin: ORIGIN, cookie, "content-type": "application/json" }, body: JSON.stringify(body) });

async function setup(t: test.TestContext, google = false, placeholder = false) {
  const provider = google ? googleProvider("fixture.apps.googleusercontent.com") : PROVIDER;
  const localEmail = placeholder ? "owner@owner.bawthub.invalid" : "owner@example.test";
  let nonce = "";
  let email = "owner@example.test";
  let subject = "idp-owner";
  let badNonce = false;
  let emailVerified = true;
  let tokenCalls = 0;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0]) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === provider.discoveryUrl) return Response.json({
      issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`,
      jwks_uri: `${ISSUER}/jwks`, id_token_signing_alg_values_supported: ["RS256"],
    });
    if (url === `${ISSUER}/jwks`) return Response.json({ keys: [jwk] });
    if (url === `${ISSUER}/token`) {
      tokenCalls++;
      const now = Math.floor(Date.now() / 1000);
      return Response.json({ access_token: "fixture-access", token_type: "Bearer", id_token: jwt({
        iss: ISSUER, aud: provider.clientId, sub: subject, email, email_verified: emailVerified,
        name: "IdP-supplied name", entityId: "injected-owner", nonce: badNonce ? "wrong" : nonce,
        iat: now, exp: now + 300,
      }) });
    }
    throw new Error("Unexpected fixture URL");
  });
  const db: Record<string, unknown[]> = { authUser: [], authSession: [], authAccount: [], authVerification: [], authPasskey: [] };
  const auth = createAuthInstance({
    baseURL: ORIGIN, secret: "x".repeat(43), settings: DEFAULT_AUTH_SETTINGS,
    database: memoryAdapter(db), oidc: [oidcOptions(provider, "fixture-secret")],
  });
  const app = new Hono();
  const ip = `203.0.113.${peer++}`;
  app.all("*", (c) => auth.handler(requestWithClientIp(c.req.raw, ip)));
  await auth.api.createUser({ body: { email: localEmail, password: "correct horse battery", name: "Local Owner", role: "admin", data: { entityId: "local-owner", emailVerified: !placeholder, emailPlaceholder: placeholder } } });
  Object.assign(db.authUser[0]!, { emailVerified: !placeholder });
  async function begin(link = false, sessionCookie = "") {
    const start = await app.request(`${ORIGIN}/api/auth/${link ? "link-social" : "sign-in/social"}`, json({
      provider: provider.providerId, callbackURL: `${ORIGIN}/`, errorCallbackURL: `${ORIGIN}/?oidc_error=1`,
    }, sessionCookie));
    assert.equal(start.status, 200);
    const url = new URL((await start.json() as { url: string }).url);
    nonce = url.searchParams.get("nonce") ?? "";
    assert.ok(nonce);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(url.searchParams.get("redirect_uri"), `${ORIGIN}/api/auth/callback/${provider.providerId}`);
    assert.deepEqual(url.searchParams.get("scope")?.split(" ").sort(), ["email", "openid", "profile"]);
    const callback = `${ORIGIN}/api/auth/callback/${provider.providerId}?code=fixture&state=${url.searchParams.get("state")}`;
    return { callback, cookie: [sessionCookie, cookies(start)].filter(Boolean).join("; ") };
  }
  const finish = (flow: { callback: string; cookie: string }) => app.request(flow.callback, { headers: { cookie: flow.cookie } });
  const login = async (email = localEmail) => {
    const response = await app.request(`${ORIGIN}/api/auth/sign-in/email`, json({ email, password: "correct horse battery" }));
    assert.equal(response.status, 200);
    return cookies(response);
  };
  return { app, auth, db, begin, finish, login, emailVerified: (value: boolean) => { emailVerified = value; }, email: (value: string) => { email = value; }, subject: (value: string) => { subject = value; }, badNonce: () => { badNonce = true; }, tokenCalls: () => tokenCalls };
}

test("verified IdP email matching a verified local user cannot implicitly link or sign in", async (t) => {
  const fixture = await setup(t);
  const response = await fixture.finish(await fixture.begin());
  assert.match(response.headers.get("location") ?? "", /error=account_not_linked/);
  assert.equal(fixture.db.authSession.length, 0);
  assert.equal(fixture.db.authAccount.filter((value) => (value as { providerId: string }).providerId === "authelia").length, 0);
  assert.equal(fixture.db.authUser.length, 1);
});

test("a new IdP email cannot create a local user, account or session", async (t) => {
  const fixture = await setup(t);
  fixture.email("new@example.test");
  const response = await fixture.finish(await fixture.begin());
  assert.match(response.headers.get("location") ?? "", /error=/);
  assert.equal(fixture.db.authUser.length, 1);
  assert.equal(fixture.db.authAccount.length, 1, "only the local password account");
  assert.equal(fixture.db.authSession.length, 0);
});

test("session-only explicit link enables later sub-bound sign-in without changing entityId", async (t) => {
  const fixture = await setup(t);
  const login = await fixture.app.request(`${ORIGIN}/api/auth/sign-in/email`, json({ email: "owner@example.test", password: "correct horse battery" }));
  assert.equal(login.status, 200);
  const link = await fixture.finish(await fixture.begin(true, cookies(login)));
  assert.equal(new URL(link.headers.get("location")!).origin, ORIGIN);
  assert.equal(fixture.db.authAccount.filter((value) => (value as { providerId: string }).providerId === "authelia").length, 1);
  fixture.db.authSession.splice(0);
  const response = await fixture.finish(await fixture.begin());
  assert.equal(fixture.db.authSession.length, 1);
  const session = await fixture.auth.api.getSession({ headers: new Headers({ cookie: cookies(response) }) });
  assert.equal(session?.user.entityId, "local-owner");
  assert.equal(session?.user.name, "Local Owner");
  fixture.db.authSession.splice(0);
  fixture.subject("replacement-after-idp-reset");
  const reset = await fixture.finish(await fixture.begin());
  assert.match(reset.headers.get("location") ?? "", /error=account_not_linked/);
  assert.equal(fixture.db.authSession.length, 0);
});

test("linking requires a session and callback nonce mismatch creates no account or session", async (t) => {
  const fixture = await setup(t);
  const anonymous = await fixture.app.request(`${ORIGIN}/api/auth/link-social`, json({ provider: "authelia" }));
  assert.equal(anonymous.status, 401);
  fixture.badNonce();
  const response = await fixture.finish(await fixture.begin());
  assert.match(response.headers.get("location") ?? "", /error=/);
  assert.equal(fixture.db.authSession.length, 0);
  assert.equal(fixture.db.authAccount.length, 1);
});

test("OIDC metadata accepts no credential, unsafe URL, duplicate ID or second automatic redirect", () => {
  assert.deepEqual(parseOidcProviders([PROVIDER]), [PROVIDER]);
  for (const provider of [
    { ...PROVIDER, clientSecret: "do-not-persist" },
    { ...PROVIDER, discoveryUrl: "http://idp.example.test/discovery" },
    { ...PROVIDER, discoveryUrl: "https://user:secret@idp.example.test/discovery" },
    { ...PROVIDER, autoRedirect: "yes" },
    { ...PROVIDER, providerId: "../session-secret" },
  ]) assert.throws(() => parseOidcProviders([provider]));
  assert.throws(() => parseOidcProviders([PROVIDER, PROVIDER]));
  const direct = { ...PROVIDER, autoRedirect: true };
  assert.deepEqual(parseOidcProviders([direct]), [direct]);
  assert.deepEqual(parseOidcProviders([{ ...PROVIDER, autoRedirect: false }]), [PROVIDER]);
  assert.throws(() => parseOidcProviders([direct, { ...direct, providerId: "second" }]), /Only one/);
  const options = oidcOptions(PROVIDER, "fixture-secret");
  assert.equal(options.disableSignUp, true);
  assert.equal(options.disableImplicitSignUp, true);
  assert.equal(options.requireIdTokenVerification, true);
});

test("Google links a placeholder owner explicitly, signs out and signs back in without changing the profile", async (t) => {
  const fixture = await setup(t, true, true);
  const cookie = await fixture.login();
  const response = await fixture.finish(await fixture.begin(true, cookie));
  assert.equal(new URL(response.headers.get("location")!).searchParams.has("error"), false);
  assert.equal(fixture.db.authUser.length, 1);
  const local = fixture.db.authUser[0] as Record<string, unknown>;
  assert.equal(local.email, "owner@owner.bawthub.invalid");
  assert.equal(local.emailPlaceholder, true);
  assert.equal(local.emailVerified, false);
  assert.equal(local.entityId, "local-owner");
  assert.equal((await fixture.app.request(`${ORIGIN}/api/auth/sign-out`, json({}, cookie))).status, 200);
  assert.equal(fixture.db.authSession.length, 0);
  const signedIn = await fixture.finish(await fixture.begin());
  const session = await fixture.auth.api.getSession({ headers: new Headers({ cookie: cookies(signedIn) }) });
  assert.equal(session?.user.entityId, "local-owner");
  assert.equal(session?.user.name, "Local Owner");
  assert.equal(session?.user.email, "owner@owner.bawthub.invalid");
});

test("Google never links an unverified email, an anonymous user, or an invalid state", async (t) => {
  const fixture = await setup(t, true, true);
  const cookie = await fixture.login();
  assert.equal((await fixture.app.request(`${ORIGIN}/api/auth/link-social`, json({ provider: "google" }))).status, 401);
  fixture.emailVerified(false);
  const unverified = await fixture.finish(await fixture.begin(true, cookie));
  assert.match(unverified.headers.get("location") ?? "", /error=/);
  assert.equal(fixture.db.authAccount.length, 1, "only local credentials");
  fixture.emailVerified(true);
  const state = await fixture.begin(true, cookie);
  state.callback = state.callback.replace(/state=[^&]+/, "state=unrelated");
  const badState = await fixture.finish(state);
  assert.match(badState.headers.get("location") ?? "", /error=/);
  assert.equal(fixture.db.authAccount.length, 1);
});

test("Google matching email and new identities cannot sign up or implicitly link", async (t) => {
  const fixture = await setup(t, true);
  for (const email of ["owner@example.test", "new@example.test"]) {
    fixture.email(email);
    const response = await fixture.finish(await fixture.begin());
    assert.match(response.headers.get("location") ?? "", /error=/);
    assert.equal(fixture.db.authUser.length, 1);
    assert.equal(fixture.db.authSession.length, 0);
    assert.equal(fixture.db.authAccount.length, 1);
  }
});

test("a Google account already linked to one user cannot be claimed by another session", async (t) => {
  const fixture = await setup(t, true);
  await fixture.finish(await fixture.begin(true, await fixture.login()));
  await fixture.auth.api.createUser({ body: { email: "second@example.test", password: "correct horse battery", name: "Second User", data: { entityId: "second-user" } } });
  const response = await fixture.finish(await fixture.begin(true, await fixture.login("second@example.test")));
  assert.match(response.headers.get("location") ?? "", /error=/);
  assert.equal(fixture.db.authAccount.filter((value) => (value as { providerId: string }).providerId === "google").length, 1);
});

test("Google ID-token nonce failure cannot link a placeholder owner", async (t) => {
  const fixture = await setup(t, true, true);
  fixture.badNonce();
  const response = await fixture.finish(await fixture.begin(true, await fixture.login()));
  assert.match(response.headers.get("location") ?? "", /error=/);
  assert.equal(fixture.db.authAccount.length, 1);
});
