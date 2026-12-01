// TASK-2426: MCP clients probe RFC 8414 discovery at the origin root, both
// bare and suffixed with the issuer path. Both answer only when MCP resources
// are configured.
import assert from "node:assert/strict";
import test from "node:test";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthRuntime } from "../lib/auth/runtime";
import { DEFAULT_AUTH_SETTINGS } from "../lib/auth/settings";
import type { BootstrapDeps } from "../lib/auth/bootstrap";
import { createAuthRoutes } from "./auth";

const ORIGIN = "https://bawthub.example.test";
const TABLES = ["authUser", "authSession", "authAccount", "authVerification", "authPasskey", "authOAuthClient", "authOAuthResource", "authOAuthClientResource", "authOAuthRefreshToken", "authOAuthAccessToken", "authOAuthConsent", "authOAuthClientAssertion"];

let fixtureIp = 8;
function setup(mcpResources: string[]) {
  const peer = `192.0.2.${fixtureIp++}`;
  const db: Record<string, unknown[]> = Object.fromEntries(TABLES.map((t) => [t, []]));
  const database = memoryAdapter(db);
  const runtime = createAuthRuntime({
    deployment: { sessions: true, baseURL: ORIGIN, mcpResources },
    secret: async () => "x".repeat(43),
    settings: async () => DEFAULT_AUTH_SETTINGS,
    database: () => database,
    peer: () => peer,
  });
  const app = createAuthRoutes(runtime, () => ({ db: { authOAuthConsent: { findMany: async () => [] } } }) as unknown as BootstrapDeps);
  return { app, runtime };
}

const PATHS = ["/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/api/auth"];

test("root discovery is 404 without MCP resources", async () => {
  const { app } = setup([]);
  for (const p of PATHS) assert.equal((await app.request(p)).status, 404, p);
});

test("root discovery serves the issuer metadata in both forms", async () => {
  const { app } = setup(["https://mcp.example.test/mcp"]);
  for (const p of PATHS) {
    const res = await app.request(p);
    assert.equal(res.status, 200, p);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.issuer, `${ORIGIN}/api/auth`);
    assert.match(String(body.registration_endpoint), /\/api\/auth\/oauth2\/register$/);
    assert.match(String(body.authorization_endpoint), /\/api\/auth\/oauth2\/authorize$/);
  }
});

test("only a signed-in user gets a supported Claude Code resource", async () => {
  const loopback = "http://localhost:8001/mcp";
  const secure = "https://mcp.example.test/mcp";
  for (const [resources, expected] of [
    [[], null], [[loopback], loopback], [[secure], secure],
    [["http://mcp.example.test:8001/mcp"], null], [[loopback, secure], null],
  ] as const) {
    const { app, runtime } = setup([...resources]);
    const endpoint = ORIGIN + "/api/auth/connected-apps";
    assert.equal((await app.request(endpoint)).status, 401);
    const auth = await runtime.getAuth();
    const credentials = { email: "sample@example.test", password: "Fixture-only-password-2468" };
    await auth.api.createUser({ body: { ...credentials, name: "Sample", data: { entityId: "sample-user" } } });
    const signIn = await app.request(ORIGIN + "/api/auth/sign-in/email", {
      method: "POST", headers: { origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify(credentials),
    });
    assert.equal(signIn.status, 200);
    const cookie = signIn.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ");
    const result = await app.request(endpoint, { headers: { cookie } });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.deepEqual(await result.json(), { apps: [], claudeCodeResource: expected });
  }
});
