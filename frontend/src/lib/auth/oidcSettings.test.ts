import assert from "node:assert/strict";
import test from "node:test";
import { googleConfiguration, readOidcSettings, saveGoogleSettings, type OidcSettings } from "./oidcSettings";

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
