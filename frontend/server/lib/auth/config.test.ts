// TASK-1467 slice 2: deployment config and the service token fail at startup
// on a bad value, and the token comparison only ever accepts the exact token.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { authDeployment, manageSignInAt, passkeyScope, sessionsEnforced } from "./deployment";
import { bearerToken, readServiceToken, ServiceTokenError, serviceTokenMatches } from "./serviceToken";

const TOKEN = "t".repeat(40);

test("sessions are off unless explicitly on; unknown values are a startup error", () => {
  assert.deepEqual(authDeployment({}), { sessions: false });
  assert.deepEqual(authDeployment({ BAWTHUB_AUTH_SESSIONS: "off" }), { sessions: false });
  assert.throws(() => authDeployment({ BAWTHUB_AUTH_SESSIONS: "yes" }), /must be "on", "enroll" or "off"/);
});

test("enroll runs the sign-in service without making sessions the request identity", () => {
  assert.throws(() => authDeployment({ BAWTHUB_AUTH_SESSIONS: "enroll" }), /requires BAWTHUB_AUTH_URL/);
  assert.throws(() => authDeployment({ BAWTHUB_AUTH_SESSIONS: "enroll", BAWTHUB_AUTH_URL: "https://example.test" }), /SERVICE_TOKEN/);
  const enroll = authDeployment({ BAWTHUB_AUTH_SESSIONS: "enroll", BAWTHUB_AUTH_URL: "https://example.test", BAWTHUB_SERVICE_TOKEN: TOKEN });
  assert.deepEqual(enroll, { sessions: true, baseURL: "https://example.test", mcpResources: [], passkey: { rpID: "example.test", origins: ["https://example.test"] }, enroll: true });
  assert.equal(sessionsEnforced(enroll), false);
  assert.equal(sessionsEnforced(authDeployment({ BAWTHUB_AUTH_SESSIONS: "on", BAWTHUB_AUTH_URL: "https://example.test", BAWTHUB_SERVICE_TOKEN: TOKEN })), true);
  assert.equal(sessionsEnforced({ sessions: false }), false);
});

test("sessions on need a bare origin and a service token", () => {
  assert.throws(() => authDeployment({ BAWTHUB_AUTH_SESSIONS: "on" }), /requires BAWTHUB_AUTH_URL/);
  for (const bad of ["not a url", "ftp://example.test", "https://example.test/app", "https://example.test/?x=1", "https://u:p@example.test"]) {
    assert.throws(() => authDeployment({ BAWTHUB_AUTH_SESSIONS: "on", BAWTHUB_AUTH_URL: bad, BAWTHUB_SERVICE_TOKEN: TOKEN }), /BAWTHUB_AUTH_URL/, bad);
  }
  assert.throws(() => authDeployment({ BAWTHUB_AUTH_SESSIONS: "on", BAWTHUB_AUTH_URL: "https://example.test" }), /SERVICE_TOKEN/);
  assert.deepEqual(
    authDeployment({ BAWTHUB_AUTH_SESSIONS: "on", BAWTHUB_AUTH_URL: "https://example.test/", BAWTHUB_SERVICE_TOKEN: TOKEN }),
    { sessions: true, baseURL: "https://example.test", mcpResources: [], passkey: { rpID: "example.test", origins: ["https://example.test"] } },
  );
  assert.deepEqual(
    authDeployment({ BAWTHUB_AUTH_SESSIONS: "on", BAWTHUB_AUTH_URL: "https://example.test", BAWTHUB_SERVICE_TOKEN: TOKEN, BAWTHUB_MCP_RESOURCES: " https://mcp.example.test/mcp/ , https://mcp.example.test/mcp" }),
    { sessions: true, baseURL: "https://example.test", mcpResources: ["https://mcp.example.test/mcp"], passkey: { rpID: "example.test", origins: ["https://example.test"] } },
  );
  assert.throws(() => authDeployment({ BAWTHUB_AUTH_SESSIONS: "on", BAWTHUB_AUTH_URL: "https://example.test", BAWTHUB_SERVICE_TOKEN: TOKEN, BAWTHUB_MCP_RESOURCES: "ftp://x" }), /BAWTHUB_MCP_RESOURCES/);
});

test("the token file wins, is trimmed and re-read; a broken file is an error, not 'no token'", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "svc-token-"));
  const file = path.join(dir, "token");
  writeFileSync(file, `  ${TOKEN}\n`);
  assert.equal(readServiceToken({ BAWTHUB_SERVICE_TOKEN_FILE: file, BAWTHUB_SERVICE_TOKEN: "x".repeat(40) }), TOKEN);
  writeFileSync(file, "r".repeat(40));
  assert.equal(readServiceToken({ BAWTHUB_SERVICE_TOKEN_FILE: file }), "r".repeat(40));
  assert.throws(() => readServiceToken({ BAWTHUB_SERVICE_TOKEN_FILE: path.join(dir, "missing") }), ServiceTokenError);
  writeFileSync(file, "\n");
  assert.throws(() => readServiceToken({ BAWTHUB_SERVICE_TOKEN_FILE: file }), ServiceTokenError);
  assert.throws(() => readServiceToken({ BAWTHUB_SERVICE_TOKEN: "short" }), /at least 32/);
  assert.equal(readServiceToken({}), null);
});

test("only the exact configured token matches", () => {
  const env = { BAWTHUB_SERVICE_TOKEN: TOKEN };
  assert.equal(serviceTokenMatches(TOKEN, env), true);
  assert.equal(serviceTokenMatches(`${TOKEN}x`, env), false);
  assert.equal(serviceTokenMatches(TOKEN.slice(1), env), false);
  assert.equal(serviceTokenMatches(null, env), false);
  assert.equal(serviceTokenMatches(TOKEN, {}), false, "no configured token never matches");
  assert.equal(bearerToken(`Bearer ${TOKEN}`), TOKEN);
  assert.equal(bearerToken(`bearer ${TOKEN}`), TOKEN);
  assert.equal(bearerToken(`Basic ${TOKEN}`), null);
  assert.equal(bearerToken("Bearer a b"), null);
  assert.equal(bearerToken(undefined), null);
});

test("passkeys default to the sign-in host; a configured domain must be a registrable parent of it", () => {
  assert.deepEqual(passkeyScope("https://app.example.test", {}), { rpID: "app.example.test", origins: ["https://app.example.test"] });
  assert.deepEqual(passkeyScope("https://app.example.com", { BAWTHUB_AUTH_PASSKEY_DOMAIN: " Example.COM " }), { rpID: "example.com", origins: ["https://app.example.com"] });
  assert.equal(passkeyScope("https://a.b.example.co.uk", { BAWTHUB_AUTH_PASSKEY_DOMAIN: "b.example.co.uk" }).rpID, "b.example.co.uk");
  assert.equal(passkeyScope("https://example.com", { BAWTHUB_AUTH_PASSKEY_DOMAIN: "example.com" }).rpID, "example.com");
  assert.equal(passkeyScope("http://localhost:5173", {}).rpID, "localhost");
  // Not a parent of the sign-in host.
  assert.throws(() => passkeyScope("https://app.example.com", { BAWTHUB_AUTH_PASSKEY_DOMAIN: "other.com" }), /parent domain/);
  assert.throws(() => passkeyScope("https://badexample.com", { BAWTHUB_AUTH_PASSKEY_DOMAIN: "example.com" }), /parent domain/);
  // Public suffixes, ICANN and private.
  assert.throws(() => passkeyScope("https://app.example.com", { BAWTHUB_AUTH_PASSKEY_DOMAIN: "com" }), /public suffix/);
  assert.throws(() => passkeyScope("https://app.example.co.uk", { BAWTHUB_AUTH_PASSKEY_DOMAIN: "co.uk" }), /public suffix/);
  assert.throws(() => passkeyScope("https://me.github.io", { BAWTHUB_AUTH_PASSKEY_DOMAIN: "github.io" }), /public suffix/);
  assert.throws(() => passkeyScope("https://app.example.com", { BAWTHUB_AUTH_PASSKEY_DOMAIN: "https://example.com" }), /domain name/);
  // Fails at startup through authDeployment.
  assert.throws(
    () => authDeployment({ BAWTHUB_AUTH_SESSIONS: "on", BAWTHUB_AUTH_URL: "https://app.example.com", BAWTHUB_SERVICE_TOKEN: TOKEN, BAWTHUB_AUTH_PASSKEY_DOMAIN: "other.com" }),
    /parent domain/,
  );
});

test("manageSignInAt: here with sessions on, else the configured manage page, else none", () => {
  const on = { sessions: true as const, baseURL: "https://dev.example.test" };
  const enroll = { ...on, enroll: true as const };
  const manage = { BAWTHUB_MANAGE_URL: " https://app.example.test " };
  assert.equal(manageSignInAt(on, manage), "here");
  // Enroll keeps identity as with sessions off, so a passkey here verifies no one.
  assert.equal(manageSignInAt(enroll, {}), null);
  assert.equal(manageSignInAt(enroll, manage), "https://app.example.test/ops/approvals?tab=operations");
  assert.equal(manageSignInAt({ sessions: false }, manage), "https://app.example.test/ops/approvals?tab=operations");
  assert.equal(manageSignInAt(enroll, { BAWTHUB_MANAGE_URL: "https://dev.example.test" }), null, "never itself");
  for (const bad of ["http://app.example.test", "https://app.example.test/path", "not a url", "https://u:p@app.example.test"]) {
    assert.throws(() => manageSignInAt(enroll, { BAWTHUB_MANAGE_URL: bad }), /BAWTHUB_MANAGE_URL/);
  }
});
