import assert from "node:assert/strict";
import test from "node:test";
import { AuthUnavailable } from "./secrets";
import { parseProxyEnrollVerifier, verifiedEnrollEmail } from "./proxyEnrollVerifier";

const config = { url: "https://login.example.test/oauth2/auth", cookieName: "_test_proxy" };

test("proxy enrollment is opt-in and requires an exact HTTPS verification endpoint", () => {
  assert.equal(parseProxyEnrollVerifier({}), null);
  const env = { BAWTHUB_ENROLL_PROXY_VERIFY_URL: config.url, BAWTHUB_ENROLL_PROXY_COOKIE: config.cookieName };
  assert.deepEqual(parseProxyEnrollVerifier(env), config);
  for (const url of ["", "http://login.example.test/oauth2/auth", "https://user@login.example.test/oauth2/auth", `${config.url}?next=elsewhere`, `${config.url}#`, `${config.url}/`]) {
    assert.throws(() => parseProxyEnrollVerifier({ ...env, BAWTHUB_ENROLL_PROXY_VERIFY_URL: url }), /HTTPS/);
  }
  assert.throws(() => parseProxyEnrollVerifier({ ...env, BAWTHUB_ENROLL_PROXY_COOKIE: "x;other" }), /cookie name/);
});

test("only the proxy session cookie and its numbered chunks reach the configured verifier", async () => {
  const actual = await verifiedEnrollEmail(config, "app=secret; _test_proxy=part; _test_proxy_1=rest; _test_proxy_csrf=no", async (url, request) => {
    assert.equal(url, config.url);
    assert.equal(request?.redirect, "error");
    assert.equal(request?.cache, "no-store");
    const headers = new Headers(request?.headers);
    assert.equal(headers.get("cookie"), "_test_proxy=part; _test_proxy_1=rest");
    assert.equal(headers.get("authorization"), null);
    return new Response(null, { status: 202, headers: { "x-auth-request-email": "verified@example.test" } });
  });
  assert.equal(actual, "verified@example.test");
});

test("missing or ambiguous proxy session never calls the verifier", async () => {
  for (const value of [undefined, "app=secret", "_test_proxy_csrf=no", "_test_proxy=one; _test_proxy=two"]) {
    assert.equal(await verifiedEnrollEmail(config, value, async () => assert.fail("unexpected verifier request")), null);
  }
});

test("all statuses except OAuth2 Proxy's 202 and missing or ambiguous emails refuse identity", async () => {
  for (const [status, email] of [[200, "verified@example.test"], [401, "verified@example.test"], [302, "verified@example.test"], [202, ""], [202, "owner"], [202, "a@example.test,b@example.test"]] as const) {
    assert.equal(await verifiedEnrollEmail(config, "_test_proxy=value", async () => new Response(null, { status, headers: { "x-auth-request-email": email } })), null);
  }
});

test("verifier errors fail closed without sending an upstream response to the browser", async () => {
  await assert.rejects(verifiedEnrollEmail(config, "_test_proxy=value", async () => new Response(null, { status: 503 })), AuthUnavailable);
  await assert.rejects(verifiedEnrollEmail(config, "_test_proxy=value", async () => { throw new Error("private details"); }), AuthUnavailable);
});
