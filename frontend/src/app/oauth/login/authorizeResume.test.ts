import { test } from "node:test";
import assert from "node:assert/strict";
import { authorizeResumeUrl } from "./authorizeResume";
import { wantsFreshLogin } from "./authorizeResume";

test("TASK-3022: resume drops the login signature and keeps the authorize request", () => {
  const url = new URL(authorizeResumeUrl("?response_type=code&client_id=c1&state=s&resource=https%3A%2F%2Fmcp.example.test%2Fmcp&exp=1&sig=abc"), "https://app.example.test");
  assert.equal(url.pathname, "/api/auth/oauth2/authorize");
  assert.equal(url.searchParams.get("client_id"), "c1");
  assert.equal(url.searchParams.get("resource"), "https://mcp.example.test/mcp");
  assert.equal(url.searchParams.has("sig"), false);
  assert.equal(url.searchParams.has("exp"), false);
});

test("TASK-3022: a satisfied prompt=login is dropped so authorize doesn't loop back to /login", () => {
  const search = "?client_id=c1&prompt=login%20consent&sig=abc";
  assert.equal(wantsFreshLogin(search), true);
  const url = new URL(authorizeResumeUrl(search), "https://app.example.test");
  assert.equal(url.searchParams.get("prompt"), "consent");
  assert.equal(new URL(authorizeResumeUrl("?prompt=login&sig=a"), "https://x.test").searchParams.has("prompt"), false);
  assert.equal(wantsFreshLogin("?client_id=c1&sig=a"), false);
});
