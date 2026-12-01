import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { proxyRoutes } from "./proxy";

const app = new Hono<AppEnv>();
app.use("*", async (c, next) => {
  setRequestUser(c, { id: "alice", email: null, via: "picker" });
  await next();
});
app.route("/", proxyRoutes);

const origin = "https://dev.bawthub.com";
const body = "Example: {{literal}}; {instruction}; target: {text_json}";
const openapi = {
  paths: { "/v1/prompts/{key}": { get: { parameters: [{ name: "key", in: "path", required: true }] } } },
  components: { schemas: {} },
};

test("raw prompt read preserves formatting escapes and strips proxy-only flag upstream", async (t) => {
  const calls: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ ok: true });
    if (url.pathname === "/openapi.json") return Response.json(openapi);
    calls.push(url);
    return Response.json({ body });
  });
  const response = await app.request(`${origin}/api/chat/proxy/v1/prompts/refine.user_frame?scope_type=global&exact=true&raw_template=true`);
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { body: string }).body, body);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].pathname, "/v1/prompts/refine.user_frame");
  assert.equal(calls[0].searchParams.get("exact"), "true");
  assert.equal(calls[0].searchParams.has("raw_template"), false);
});

test("ordinary prompt editor reads still unescape template literal braces", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ ok: true });
    if (url.pathname === "/openapi.json") return Response.json(openapi);
    return Response.json({ body });
  });
  const response = await app.request(`${origin}/api/chat/proxy/v1/prompts/refine.user_frame?scope_type=global&exact=true`);
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { body: string }).body,
    "Example: {literal}; {instruction}; target: {text_json}");
});
