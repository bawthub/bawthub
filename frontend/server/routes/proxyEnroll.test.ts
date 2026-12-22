import assert from "node:assert/strict";
import test from "node:test";
import type { AuthRuntime } from "../lib/auth/runtime";
import { createAuthRoutes } from "./auth";

const origin = "https://dev.example.test";
const path = "/api/auth/enroll/proxy";

async function assertEnrollRefusal(response: Response, code: string, signInUrl?: string) {
  const body: unknown = await response.json();
  assert.ok(body && typeof body === "object" && "code" in body);
  assert.equal(body.code, code);
  assert.equal("signInUrl" in body ? body.signInUrl : undefined, signInUrl);
}

test("configured proxy enrollment ignores inbound identity without a verified session", async () => {
  const oldEnv = process.env;
  process.env = {
    ...oldEnv,
    BAWTHUB_IDENTITY_HEADERS: "untrusted",
    BAWTHUB_ENROLL_PROXY_VERIFY_URL: "https://login.example.test/oauth2/auth",
    BAWTHUB_ENROLL_PROXY_COOKIE: "_test_proxy",
  };
  try {
    const rt: AuthRuntime = {
      deployment: { sessions: true, enroll: true, baseURL: origin },
      getAuth: async () => assert.fail("a refused request must not access auth"),
      clientIp: async () => null,
      sessionUser: async () => assert.fail("a refused request must not look up a session"),
      allowAppPasskeys: async () => assert.fail("a refused request must not look up the phone app"),
    };
    const routes = createAuthRoutes(rt, () => assert.fail("a refused request must not access the owner store"));
    const headers = { "x-forwarded-user": "test-user", "x-auth-request-email": "test@example.test", "remote-email": "test@example.test" };
    const refused = await routes.request(path, { method: "POST", headers: { ...headers, origin } });
    assert.equal(refused.status, 403);
    await assertEnrollRefusal(refused, "not_verified", "https://login.example.test/oauth2/start");
    assert.equal(refused.headers.get("set-cookie"), null);
    assert.equal(refused.headers.get("cache-control"), "no-store");
    const wrongOrigin = await routes.request(path, { method: "POST", headers: { ...headers, origin: "https://other.example.test" } });
    assert.equal(wrongOrigin.status, 403);
    await assertEnrollRefusal(wrongOrigin, "bad_origin");
    process.env.BAWTHUB_IDENTITY_HEADERS = "trusted";
    assert.throws(() => createAuthRoutes(rt, () => assert.fail("invalid config must not access the owner store")), /trust to be off/);
  } finally {
    process.env = oldEnv;
  }
});
