import assert from "node:assert/strict";
import test from "node:test";
import { googleProvider, googleSetup, GOOGLE_DISCOVERY_URL } from "./google";
import { parseOidcProviders } from "./oidc";

test("Google setup derives the exact callback from the configured origin", () => {
  assert.deepEqual(googleSetup("https://hub.example.com:8443"), { redirectUri: "https://hub.example.com:8443/api/auth/callback/google", error: null });
  for (const origin of ["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000", "https://hub.example.co.uk"]) {
    assert.equal(googleSetup(origin).error, null, origin);
  }
  for (const origin of ["http://hub.example.com", "https://10.0.0.5", "https://[fd00::1]", "https://hub.local", "https://hub.internal", "https://hub.example.test", "https://hub.not-a-real-tld", "https://com"]) {
    assert.ok(googleSetup(origin).error, origin);
  }
});

test("reserved Google ID cannot point at another provider or carry another label", () => {
  const provider = googleProvider("fixture.apps.googleusercontent.com");
  assert.equal(provider.discoveryUrl, GOOGLE_DISCOVERY_URL);
  assert.deepEqual(parseOidcProviders([provider]), [provider]);
  assert.throws(() => parseOidcProviders([{ ...provider, discoveryUrl: "https://attacker.example.com/discovery" }]));
  assert.throws(() => parseOidcProviders([{ ...provider, displayName: "Other provider" }]));
});
