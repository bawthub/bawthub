import assert from "node:assert/strict";
import test from "node:test";
import { googleConfiguration, readOidcSettings, saveGoogleSettings, type OidcSettings, providerConfiguration, providerIdFor, providerRedirectUri } from "./oidcSettings";

const google = { providerId: "google", displayName: "Google", discoveryUrl: "https://accounts.google.com/.well-known/openid-configuration", clientId: "" };
const custom = { providerId: "custom", displayName: "Custom", discoveryUrl: "https://idp.example.com/discovery", clientId: "other" };
const settings: OidcSettings = { revision: 4, providers: [custom], google: { provider: google, redirectUri: "https://hub.example.com/api/auth/callback/google", error: null } };

test("Google editor preserves other provider metadata and omits blank/disabled credentials", () => {
  assert.deepEqual(googleConfiguration(settings, true, " client ", "write-only"), {
    providers: [custom, { ...google, clientId: "client" }], expectedRevision: 4, secrets: { google: "write-only" },
  });
  assert.deepEqual(googleConfiguration({ ...settings, providers: [custom, { ...google, clientId: "old" }] }, false, "old", "ignored"), {
    providers: [custom], expectedRevision: 4,
  });
  assert.equal(Object.hasOwn(googleConfiguration(settings, true, "client", ""), "secrets"), false);
});

test("metadata read exposes deliberate off/sign-in/forbidden states", async (t) => {
  for (const [status, kind] of [[404, "off"], [401, "sign-in"], [403, "forbidden"]] as const) {
    const stub = t.mock.method(globalThis, "fetch", async () => new Response(null, { status }));
    assert.deepEqual(await readOidcSettings(), { kind });
    stub.mock.restore();
  }
});

test("save sends secret only in the request and presents safe revision-conflict text", async (t) => {
  let request: RequestInit | undefined;
  t.mock.method(globalThis, "fetch", async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => { request = init; return new Response("sensitive diagnostic", { status: 409 }); });
  await assert.rejects(saveGoogleSettings(settings, true, "client", "write-only"), /Close and reopen/);
  assert.equal(request?.credentials, "same-origin");
  assert.equal(request?.method, "PUT");
  assert.equal(JSON.parse(String(request?.body)).secrets.google, "write-only");
});

test("custom providers keep the others, one automatic redirect, and send a secret only when typed", () => {
  const row = (providerId: string, extra = {}) => ({ providerId, displayName: providerId, clientId: "c", discoveryUrl: "https://idp.example.com/x", ...extra });
  const settings = {
    revision: 4, providers: [row("google"), row("first", { autoRedirect: true })],
    google: { redirectUri: "https://hub.example.com/api/auth/callback/google", error: null, provider: row("google") },
  };
  const added = providerConfiguration(settings, row("second", { autoRedirect: true }), "typed");
  assert.deepEqual(added, {
    providers: [row("google"), row("first"), row("second", { autoRedirect: true })], expectedRevision: 4, secrets: { second: "typed" },
  });
  assert.deepEqual(providerConfiguration(settings, row("first"), ""), { providers: [row("google"), row("first")], expectedRevision: 4 });
  assert.equal(providerRedirectUri(settings, "second"), "https://hub.example.com/api/auth/callback/second");
  assert.equal(providerIdFor("My Authelia!", []), "my-authelia");
  assert.equal(providerIdFor("Google", []), "google-2");
  assert.equal(providerIdFor("家", ["provider"]), "provider-2");
  assert.equal(providerIdFor(" ", []), "");
});
