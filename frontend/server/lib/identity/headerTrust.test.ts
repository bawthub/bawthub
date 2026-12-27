import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Hono } from "hono";
import { checkIdentityHeaderTrust, identityHeaderTrust, identityHeadersTrusted, provenProxyIdentity } from "./headerTrust";

const SECRET = "p".repeat(40);
const trusted = { BAWTHUB_IDENTITY_HEADERS: "trusted", BAWTHUB_IDENTITY_PROXY_SECRET: SECRET };

async function identity(env: NodeJS.ProcessEnv, headers: Record<string, string>): Promise<string | null> {
  const app = new Hono().get("/", (c) => c.json(provenProxyIdentity(c, env)));
  return (await (await app.request("/", { headers })).json()) as string | null;
}

test("forwarded identity headers require explicit trust in every environment", () => {
  assert.equal(identityHeaderTrust({}), "untrusted");
  assert.equal(identityHeaderTrust({ NODE_ENV: "development" }), "untrusted");
  assert.equal(identityHeaderTrust({ NODE_ENV: "production" }), "untrusted");
  assert.equal(identityHeaderTrust({ NODE_ENV: "production", BAWTHUB_IDENTITY_HEADERS: " " }), "untrusted");
  assert.equal(identityHeaderTrust({ NODE_ENV: "production", BAWTHUB_IDENTITY_HEADERS: "trusted" }), "trusted");
  assert.equal(identityHeaderTrust({ BAWTHUB_IDENTITY_HEADERS: " trusted " }), "trusted");
});

test("an invalid setting is a startup error, never a silent guess", () => {
  for (const value of ["yes", "true", "TRUSTED", "1"]) {
    assert.throws(() => checkIdentityHeaderTrust({ BAWTHUB_IDENTITY_HEADERS: value }), /BAWTHUB_IDENTITY_HEADERS/);
  }
});

test("trust without a usable secret believes nobody and says so at startup", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const headers = { "x-forwarded-email": "alice@example.test", "x-bawthub-proxy-secret": "short" };
  for (const secret of [{}, { BAWTHUB_IDENTITY_PROXY_SECRET: "short" }, { BAWTHUB_IDENTITY_PROXY_SECRET_FILE: "/missing/secret" }]) {
    const env = { BAWTHUB_IDENTITY_HEADERS: "trusted", ...secret };
    assert.equal(identityHeadersTrusted(env), false);
    assert.equal(await identity(env, headers), null);
    checkIdentityHeaderTrust(env);
  }
  assert.equal(logged.mock.callCount(), 3);
  checkIdentityHeaderTrust(trusted);
  assert.equal(logged.mock.callCount(), 3);
});

test("only the configured header is believed, and only beside the proxy's secret", async () => {
  const email = { "x-forwarded-email": "alice@example.test" };
  const proven = { "x-bawthub-proxy-secret": SECRET };
  assert.equal(identityHeadersTrusted(trusted), true);
  assert.equal(await identity(trusted, { ...email, ...proven }), "alice@example.test");
  assert.equal(await identity(trusted, email), null);
  assert.equal(await identity(trusted, { ...email, "x-bawthub-proxy-secret": `${SECRET}x` }), null);
  assert.equal(await identity({ BAWTHUB_IDENTITY_PROXY_SECRET: SECRET }, { ...email, ...proven }), null);
  for (const other of ["x-auth-request-email", "remote-email", "remote-user", "x-forwarded-user"]) {
    assert.equal(await identity(trusted, { [other]: "alice", ...proven }), null, other);
  }
  const named = { ...trusted, BAWTHUB_IDENTITY_HEADER: "Remote-User" };
  assert.equal(await identity(named, { "remote-user": "alice", ...email, ...proven }), "alice");
});

test("the secret can come from a file", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "proxy-secret-")), "secret");
  writeFileSync(file, `${SECRET}\n`);
  const env = { BAWTHUB_IDENTITY_HEADERS: "trusted", BAWTHUB_IDENTITY_PROXY_SECRET_FILE: file };
  assert.equal(await identity(env, { "x-forwarded-email": "a@example.test", "x-bawthub-proxy-secret": SECRET }), "a@example.test");
});

test("only the existing root production surface opts into header trust, with a secret", () => {
  const compose = readFileSync(new URL("../../../../docker-compose.yml", import.meta.url), "utf8");
  const [before, after] = compose.split("\n  frontend-prod:");
  assert.ok(after);
  assert.doesNotMatch(before, /BAWTHUB_IDENTITY_HEADERS=trusted/);
  const prod = after.split(/\n {2}[a-zA-Z][\w-]*:/)[0];
  assert.match(prod, /- BAWTHUB_IDENTITY_HEADERS=trusted/);
  assert.match(prod, /- BAWTHUB_IDENTITY_PROXY_SECRET_FILE=\S/);
  assert.equal(compose.match(/BAWTHUB_IDENTITY_HEADERS=trusted/g)?.length, 1);
});
