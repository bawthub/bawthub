import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { ORIGIN_ERRORS, proxyIntegration } from "./integrationProxy";

const app = new Hono();
app.all("*", (c) => proxyIntegration(c, new URL("http://app:8642/v1/integrations/google-keep/callback")));
const origin = "https://dev.bawthub.com";

for (const path of ["login", "login/poll"]) {
  test(`Nextcloud ${path} forwards only its browser binding cookie`, async (t) => {
    const nextcloud = new Hono();
    nextcloud.all("*", (c) => proxyIntegration(c, new URL(`http://app:8642/v1/integrations/nextcloud-talk/${path}`)));
    t.mock.method(globalThis, "fetch", async (_url: unknown, options?: RequestInit) => {
      assert.equal(new Headers(options?.headers).get("cookie"), "__Secure-bawthub-nextcloud-login=nextcloud-binding");
      return Response.json({ status: "pending" }, { headers: { "set-cookie": "__Secure-bawthub-nextcloud-login=nextcloud-binding; Secure; HttpOnly" } });
    });
    const response = await nextcloud.request(origin + "/poll", { method: "POST", headers: { host: "dev.bawthub.com", origin, cookie: "session=SECRET; __Secure-bawthub-integration=google-binding; __Secure-bawthub-nextcloud-login=nextcloud-binding" } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("set-cookie") ?? "", /nextcloud-binding/);
    assert.equal(response.headers.get("cache-control"), "no-store");
  });
}

for (const badOrigin of [undefined, "https://evil.example", "null", "http://dev.bawthub.com", "not a URL"]) {
  test(`rejects mutation origin ${badOrigin}`, async (t) => {
    let called = false;
    t.mock.method(globalThis, "fetch", async () => { called = true; return Response.json({}); });
    const response = await app.request(origin + "/connect", { method: "POST", headers: { host: "dev.bawthub.com", ...(badOrigin ? { origin: badOrigin } : {}) } });
    assert.equal(response.status, 403);
    assert.equal(called, false);
  });
}

// TASK-1563: a tenant reached over plain HTTP on a trusted network.
const tenant = "http://192.0.2.10:3100";
async function plainMutation(t: { mock: typeof test.mock }, path: string, headers: Record<string, string>, trusted = false) {
  const plain = new Hono<AppEnv>();
  plain.use("*", async (c, next) => { c.set("trustedForwardedHeaders", trusted); await next(); });
  plain.all("*", (c) => proxyIntegration(c, new URL(`http://app:8642${new URL(c.req.url).pathname}`)));
  let called = false;
  t.mock.method(globalThis, "fetch", async () => { called = true; return Response.json({ configured: true }); });
  const response = await plain.request(tenant + path, { method: "PUT", headers: { host: "192.0.2.10:3100", ...headers }, body: "{}" });
  return { response, called };
}

test("a plain-HTTP tenant saves integration credentials from its own origin", async (t) => {
  const { response, called } = await plainMutation(t, "/v1/integrations/sonarr/credentials", { origin: tenant });
  assert.equal(response.status, 200);
  assert.equal(called, true);
});

for (const [label, headers] of [
  ["another http host", { origin: "http://192.0.2.11:3100" }],
  ["another port", { origin: "http://192.0.2.10:8642" }],
  ["an https edge", { origin: tenant, "x-forwarded-proto": "https" }],
  ["a non-web scheme", { origin: "ftp://192.0.2.10:3100" }],
] as const) {
  test(`a plain-HTTP tenant still refuses ${label}`, async (t) => {
    const { response, called } = await plainMutation(t, "/v1/integrations/sonarr/credentials", headers, label === "an https edge");
    assert.equal(response.status, 403);
    assert.equal(called, false);
  });
}

for (const path of ["/v1/integrations/google-keep/connect", "/v1/integrations/mcp-servers/tools/connect", "/v1/integrations/nextcloud-talk/login","/v1/integrations/nextcloud-talk/login/poll"]) {
  test(`plain HTTP explains that ${path} needs HTTPS`, async (t) => {
    const { response, called } = await plainMutation(t, path, { origin: tenant });
    assert.equal(response.status, 403);
    assert.equal(called, false);
    const { detail } = (await response.json()) as { detail: unknown };
    assert.deepEqual(detail, path.includes("nextcloud-talk")
      ? { code: "https_required", message: ORIGIN_ERRORS.https_required } : "https_required");
  });
}

test("an HTTPS edge forwarding to a plain listener keeps https origins", async (t) => {
  const { response } = await plainMutation(t, "/v1/integrations/google-keep/connect", { host: "app.example.test", origin: "https://app.example.test", "x-forwarded-proto": "https" });
  assert.equal(response.status, 200);
});

test("client-supplied forwarded scheme cannot impersonate a configured edge", async (t) => {
  const { response, called } = await plainMutation(t, "/v1/integrations/sonarr/credentials",
    { origin: tenant, "x-forwarded-proto": "https" });
  assert.equal(response.status, 200, "untrusted XFP is ignored; actual HTTP Host and Origin match");
  assert.equal(called, true);
});

test("route-local mutation guard honors forwarded hosts only after the shared trust decision", async (t) => {
  const headers = { origin: "https://edge.example.test", "x-forwarded-host": "edge.example.test" };
  assert.equal((await plainMutation(t, "/v1/integrations/sonarr/credentials", headers)).response.status, 403);
  assert.equal((await plainMutation(t, "/v1/integrations/sonarr/credentials", headers, true)).response.status, 200);
});

test("passes only binding cookie, does not follow redirect, preserves callback headers", async (t) => {
  t.mock.method(globalThis, "fetch", async (_url: unknown, options?: RequestInit) => {
    assert.equal(options?.redirect, "manual");
    assert.equal(new Headers(options?.headers).get("cookie"), "__Secure-bawthub-integration=binding");
    return new Response(null, { status: 303, headers: { location: "/settings/integrations?integration_result=connected", "set-cookie": "__Secure-bawthub-integration=; Max-Age=0" } });
  });
  const response = await app.request(origin + "/callback", { headers: { cookie: "login=SECRET; __Secure-bawthub-integration=binding; other=SECRET" } });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/settings/integrations?integration_result=connected");
  assert.ok(response.headers.get("set-cookie"));
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
});

test("an MCP server sign-in forwards only its own binding cookie", async (t) => {
  const mcp = new Hono();
  mcp.all("*", (c) => proxyIntegration(c, new URL("http://app:8642/v1/integrations/mcp-servers/tools/callback")));
  t.mock.method(globalThis, "fetch", async (_url: unknown, options?: RequestInit) => {
    assert.equal(new Headers(options?.headers).get("cookie"), "__Secure-bawthub-mcp-login=mcp-binding");
    return new Response(null, { status: 303, headers: { location: "/settings/mcp-servers?mcp_server=tools&mcp_result=connected" } });
  });
  const response = await mcp.request(origin + "/callback", { headers: { cookie: "session=SECRET; __Secure-bawthub-integration=google-binding; __Secure-bawthub-mcp-login=mcp-binding" } });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/settings/mcp-servers?mcp_server=tools&mcp_result=connected");
});

test("accepts same-origin configuration and preserves body", async (t) => {
  t.mock.method(globalThis, "fetch", async (_url: unknown, options?: RequestInit) => {
    assert.equal(options?.body, '{"client_id":"test"}');
    assert.equal(new Headers(options?.headers).get("origin"), origin);
    return Response.json({ configured: true });
  });
  const response = await app.request(origin + "/client", { method: "PUT", headers: { host: "dev.bawthub.com", origin }, body: '{"client_id":"test"}' });
  assert.equal(response.status, 200);
});

for (const location of ["https://evil.example", "//evil.example", "/chat/loopy"]) {
  test(`rejects unexpected redirect ${location}`, async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 303, headers: { location } }));
    assert.equal((await app.request(origin + "/callback")).status, 502);
  });
}
