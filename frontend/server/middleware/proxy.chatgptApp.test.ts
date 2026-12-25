import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { withToken } from "../lib/auth/serviceTokenFixture";
import { setRequestUser } from "../lib/identity/requestUser";
import { proxyRoutes } from "./proxy";

const app = new Hono<AppEnv>();
app.use("*", async (c, next) => { setRequestUser(c, { id: "alice", email: null, via: "picker" }); await next(); });
app.route("/", proxyRoutes);

test("all browser proxy aliases refuse the app token broker, including encoded and trailing-slash paths", async (t) => {
  const upstream: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ status: "ok" });
    upstream.push(url.pathname);
    return Response.json({ access_token: "must-not-be-returned" });
  });
  for (const path of [
    "/api/chat/proxy/v1/providers/chatgpt-app/token",
    "/api/llm/providers/chatgpt-app/token/",
    "/api/chat/providers/chatgpt-app/token",
    "/api/chat/proxy/v1/providers/%63hatgpt-app/%74oken",
    "/api/chat/proxy/v1/providers%2Fchatgpt-app%2Ftoken",
    "/api/chat/proxy/v1/providers/chatgpt-app/token?force=true",
  ]) {
    const response = await app.request(path);
    assert.equal(response.status, 404, path);
    assert.doesNotMatch(await response.text(), /must-not-be-returned/);
  }
  assert.deepEqual(upstream, []);
});

test("the app browser flow still forwards privately and preserves no-store", async (t) => {
  withToken(t);
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, options?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ status: "ok" });
    if (url.pathname === "/openapi.json") return Response.json({ paths: { "/v1/providers/chatgpt-app/browser/complete": { post: {} } } });
    calls.push(url.pathname);
    assert.equal(options?.method, "POST");
    assert.deepEqual(JSON.parse(String(options?.body)), { session_id: "test", callback_url: "synthetic-private-callback" });
    return Response.json({ status: "connected" }, { headers: { "cache-control": "no-store" } });
  });
  const response = await app.request("/api/chat/proxy/v1/providers/chatgpt-app/browser/complete", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ session_id: "test", callback_url: "synthetic-private-callback" }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(calls, ["/v1/providers/chatgpt-app/browser/complete"]);
});
