/** TASK-2370: the generic proxy adds llm-bawt's service bearer only on operator routes, after the person check. */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser, setSignInStatus } from "../lib/identity/requestUser";
import { setServiceCaller } from "../lib/identity/serviceCaller";
import { llmOrigins, withLlmApiKey } from "../lib/auth/llmApiKey";
import { proxyRoutes } from "./proxy";

const TOKEN = "s".repeat(40);
const MUTATIONS = [
  ["DELETE", "/v1/history", "own"],
  ["DELETE", "/v1/history/m1", "own"],
  ["POST", "/v1/history/m1/keep-full", "own"],
  ["POST", "/v1/memory/forget", "own"],
  ["POST", "/v1/memory/restore", "own"],
  ["POST", "/v1/history/summarize", "admin"],
  ["POST", "/v1/history/summarize/rebuild", "admin"],
  ["DELETE", "/v1/history/summary/s1", "admin"],
] as const;
const json = (schema: unknown) => ({ content: { "application/json": { schema } } });
const OPENAPI = {
  components: { schemas: { Open: { type: "object", additionalProperties: true } } },
  paths: {
    ...Object.fromEntries(MUTATIONS.map(([method, path, scope]) => [path, {
      [method.toLowerCase()]: {
        parameters: scope === "own" && path !== "/v1/memory/forget" ? [{ name: "user_id", in: "query" }] : [],
        ...(path === "/v1/memory/forget" ? {
          requestBody: json({ type: "object", properties: { user_id: { type: "string" } } }),
        } : {}),
      },
    }])),
    "/v1/tool-approval-policies/{policy_id}": {
      patch: { parameters: [{ name: "policy_id", in: "path", required: true }], requestBody: json({ $ref: "#/components/schemas/Open" }) },
    },
    "/v1/ops/operations": { get: {} },
    "/v1/internal/bot-secrets/{short_name}/reveal": {
      post: { parameters: [{ name: "short_name", in: "path", required: true }, { name: "user_id", in: "query", required: true }] },
    },
    "/v1/integrations/{integration_id}/credentials": {
      put: { parameters: [{ name: "integration_id", in: "path", required: true }], requestBody: json({ $ref: "#/components/schemas/Open" }) },
    },
  },
};

function appAs(identity: "person" | "bot" | "cron" | "nobody" | "member" | "admin") {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    if (identity === "member" || identity === "admin") setSignInStatus(c, "user");
    if (identity !== "nobody") setRequestUser(c, {
      id: "alice", email: null, via: identity === "member" || identity === "admin" ? "session" : "picker",
      ...(identity === "member" || identity === "admin" ? { role: identity } : {}),
    });
    if (identity === "bot") setServiceCaller(c, { kind: "bot", botId: "byte", verified: true });
    if (identity === "cron") setServiceCaller(c, { kind: "cron", job: "fixture", verified: true });
    await next();
  });
  app.route("/", proxyRoutes);
  return app;
}

function mockBackend(t: TestContext) {
  const calls: Array<{ url: URL; authorization: string | null; apiKey: string | null; body: unknown }> = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, options?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname === "/health") return Response.json({ ok: true });
    if (url.pathname === "/openapi.json") return Response.json(OPENAPI);
    const sent = new Headers(options?.headers);
    calls.push({
      url, authorization: sent.get("authorization"), apiKey: sent.get("X-LLM-Bawt-Key"),
      body: typeof options?.body === "string" ? JSON.parse(options.body) : null,
    });
    return Response.json({ ok: true });
  });
  return calls;
}

const origin = "https://dev.bawthub.com";
const headers = { host: "dev.bawthub.com", origin, "content-type": "application/json" };

function withToken(t: TestContext) {
  const previous = process.env.BAWTHUB_SERVICE_TOKEN;
  const previousFile = process.env.BAWTHUB_SERVICE_TOKEN_FILE;
  delete process.env.BAWTHUB_SERVICE_TOKEN_FILE;
  process.env.BAWTHUB_SERVICE_TOKEN = TOKEN;
  t.after(() => {
    if (previous === undefined) delete process.env.BAWTHUB_SERVICE_TOKEN;
    else process.env.BAWTHUB_SERVICE_TOKEN = previous;
    if (previousFile === undefined) delete process.env.BAWTHUB_SERVICE_TOKEN_FILE;
    else process.env.BAWTHUB_SERVICE_TOKEN_FILE = previousFile;
  });
}

test("a person's operator write carries the bearer; ordinary routes never do", async (t) => {
  withToken(t);
  const calls = mockBackend(t);
  const app = appAs("person");
  const patch = await app.request(`${origin}/api/chat/proxy/v1/tool-approval-policies/7`, {
    method: "PATCH", headers, body: '{"enabled":false}',
  });
  assert.equal(patch.status, 200);
  const credentials = await app.request(`${origin}/api/chat/proxy/v1/integrations/unraid/credentials`, {
    method: "PUT", headers, body: '{"values":{}}',
  });
  assert.equal(credentials.status, 200);
  const read = await app.request(`${origin}/api/chat/proxy/v1/ops/operations`, { headers });
  assert.equal(read.status, 200);

  assert.deepEqual(calls.map((call) => [call.url.pathname, call.authorization]), [
    ["/v1/tool-approval-policies/7", `Bearer ${TOKEN}`],
    ["/v1/integrations/unraid/credentials", `Bearer ${TOKEN}`],
    ["/v1/ops/operations", null],
  ]);
});

test("a bot's operator write is refused before reaching llm-bawt", async (t) => {
  withToken(t);
  const calls = mockBackend(t);
  const response = await appAs("bot").request(`${origin}/api/chat/proxy/v1/tool-approval-policies/7`, {
    method: "PATCH", headers, body: '{"enabled":false}',
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json() as { code: string }).code, "operator_required");
  assert.equal(calls.length, 0);
});

test("foreign owners are rejected before mutation credentials can be attached", async (t) => {
  withToken(t);
  const calls = mockBackend(t);
  for (const [method, path, scope] of MUTATIONS) {
    if (scope !== "own") continue;
    const response = await appAs("member").request(`${origin}/api/chat/proxy${path}?user_id=bob`, {
      method, headers, body: method === "DELETE" ? undefined : "{}",
    });
    assert.equal(response.status, 403, path);
    assert.equal((await response.json() as { code: string }).code, "user_mismatch");
  }
  const bodyMismatch = await appAs("member").request(`${origin}/api/chat/proxy/v1/memory/forget`, {
    method: "POST", headers, body: '{"user_id":"bob","count":1}',
  });
  assert.equal(bodyMismatch.status, 403);
  assert.equal(calls.length, 0);
});

test("encoded mutation paths retain the same person requirement", async (t) => {
  withToken(t);
  const calls = mockBackend(t);
  for (const path of ["/v1/history%2Fm1", "/v1/history%2Fsummary%2Fs1"]) {
    const response = await appAs("bot").request(`${origin}/api/chat/proxy${path}`, {
      method: "DELETE", headers,
    });
    assert.equal(response.status, 403, path);
    assert.equal((await response.json() as { code: string }).code, "operator_required");
  }
  assert.equal(calls.length, 0);
});

test("missing service credentials fail closed rather than forwarding an API-key-only mutation", async (t) => {
  withToken(t);
  // withToken isolates both token sources from the deployed configuration.
  process.env.BAWTHUB_SERVICE_TOKEN = "";
  const calls = mockBackend(t);
  t.mock.method(globalThis, "fetch", withLlmApiKey(globalThis.fetch, llmOrigins(), () => "fixture-api-key"));
  for (const [method, path] of MUTATIONS) {
    const response = await appAs("admin").request(`${origin}/api/chat/proxy${path}`, {
      method, headers, body: method === "DELETE" ? undefined : "{}",
    });
    assert.equal(response.status, 503, path);
    assert.equal((await response.json() as { code: string }).code, "service_token_unconfigured");
  }
  assert.equal(calls.length, 0);
});

test("all mutation routes carry both credentials, with own records bound before forwarding", async (t) => {
  withToken(t);
  const calls = mockBackend(t);
  t.mock.method(globalThis, "fetch", withLlmApiKey(globalThis.fetch, llmOrigins(), () => "fixture-api-key"));
  for (const prefix of ["/api/chat/proxy", "/api/llm", "/api/chat"]) {
    for (const [method, path, scope] of MUTATIONS) {
      const suffix = prefix === "/api/chat/proxy" ? path : path.slice(3);
      const response = await appAs("admin").request(`${origin}${prefix}${suffix}`, {
        method, headers, body: method === "DELETE" ? undefined : "{}",
      });
      assert.equal(response.status, 200, `${method} ${prefix}${suffix}`);
      const call = calls.at(-1)!;
      assert.equal(call.authorization, `Bearer ${TOKEN}`);
      assert.equal(call.apiKey, "fixture-api-key");
      if (path === "/v1/memory/forget") {
        assert.deepEqual(call.body, { user_id: "alice" });
        assert.equal(call.url.searchParams.get("user_id"), null);
      } else {
        assert.equal(call.url.searchParams.get("user_id"), scope === "own" ? "alice" : null);
      }
    }
  }
  assert.equal(calls.length, MUTATIONS.length * 3);
});

test("members can mutate their own records, but not unscoped summaries", async (t) => {
  withToken(t);
  const calls = mockBackend(t);
  for (const [method, path, scope] of MUTATIONS) {
    const before = calls.length;
    const response = await appAs("member").request(`${origin}/api/chat/proxy${path}`, {
      method, headers, body: method === "DELETE" ? undefined : "{}",
    });
    assert.equal(response.status, scope === "own" ? 200 : 403, path);
    assert.equal(calls.length - before, scope === "own" ? 1 : 0, path);
    if (scope === "admin") assert.equal((await response.json() as { code: string }).code, "admin_required");
  }
});

test("no mutation bearer is lent to bots, jobs or anonymous callers", async (t) => {
  withToken(t);
  const calls = mockBackend(t);
  for (const identity of ["bot", "cron", "nobody"] as const) {
    for (const [method, path] of MUTATIONS) {
      const response = await appAs(identity).request(`${origin}/api/chat/proxy${path}`, {
        method, headers: { ...headers, authorization: "Bearer client-chosen" },
        body: method === "DELETE" ? undefined : "{}",
      });
      assert.equal(response.status, 403, `${identity}: ${method} ${path}`);
    }
  }
  assert.equal(calls.length, 0);
});

test("an encoded path can't slip an operator write past the check", async (t) => {
  withToken(t);
  const calls = mockBackend(t);
  const response = await appAs("bot").request(`${origin}/api/chat/proxy/v1/tool-approval-policies%2F7`, {
    method: "PATCH", headers, body: '{"enabled":false}',
  });
  // uvicorn decodes %2F before routing, so the check matches the decoded path too.
  assert.equal(response.status, 403);
  assert.equal((await response.json() as { code: string }).code, "operator_required");
  assert.equal(calls.length, 0);
});

test("a secret reveal names the signed-in admin and is refused to everyone else", async (t) => {
  withToken(t);
  const calls = mockBackend(t);
  const url = `${origin}/api/chat/proxy/v1/internal/bot-secrets/api-key/reveal`;
  for (const identity of ["person", "bot", "cron", "nobody", "member"] as const) {
    assert.equal((await appAs(identity).request(url, { method: "POST", headers })).status, 403, identity);
  }
  assert.equal((await appAs("admin").request(`${url}?user_id=bob`, { method: "POST", headers })).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await appAs("admin").request(url, { method: "POST", headers })).status, 200);
  assert.deepEqual(calls.map((call) => [call.url.searchParams.get("user_id"), call.authorization]), [["alice", `Bearer ${TOKEN}`]]);
});
