import assert from "node:assert/strict";
import { test } from "node:test";
import { parseGoogleClientJson } from "./googleClientJson";

const redirect = "https://hub.example.com/api/auth/callback/google";
const id = "fixture.apps.googleusercontent.com";
const secret = "fake-test-secret";

function web(redirectUris: string[]) {
  return JSON.stringify({ web: {
    client_id: id, project_id: "fixture-project", auth_uri: "https://accounts.google.com/o/oauth2/auth",
    token_uri: "https://oauth2.googleapis.com/token", client_secret: secret, redirect_uris: redirectUris,
  } });
}

test("reads a one-line Web application download without retaining metadata", () => {
  assert.deepEqual(parseGoogleClientJson(web([redirect]), redirect),
    { ok: true, clientId: id, secret, redirectMatches: true });
});

test("requires an exact registered redirect, but accepts credentials without it", () => {
  for (const uris of [[], [`${redirect}/`], [redirect.replace("https:", "http:")]]) {
    assert.deepEqual(parseGoogleClientJson(web(uris), redirect),
      { ok: true, clientId: id, secret, redirectMatches: false });
  }
});

test("refuses a Desktop app and malformed JSON without echoing raw file contents", () => {
  assert.deepEqual(parseGoogleClientJson(JSON.stringify({ installed: { client_id: id, client_secret: secret } }), redirect),
    { ok: false, message: "This is a Desktop app client. Create a Web application client instead." });
  assert.deepEqual(parseGoogleClientJson(secret, redirect),
    { ok: false, message: "This file isn't valid JSON. Download the client JSON from Google Cloud." });
});

test("requires a nonempty string ID and secret in the web object", () => {
  for (const input of [null, [], { web: { client_id: id } }, { web: { client_secret: secret } },
    { web: { client_id: 42, client_secret: secret } }, { web: { client_id: id, client_secret: " " } }]) {
    assert.deepEqual(parseGoogleClientJson(JSON.stringify(input), redirect),
      { ok: false, message: "This file is missing a Web application client ID or secret." });
  }
});
