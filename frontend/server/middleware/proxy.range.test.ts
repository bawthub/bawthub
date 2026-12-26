/**
 * TASK-1115: saved reply audio seeks through the proxy. Range and validators
 * reach llm-bawt; 206, 416, 204, 304 and HEAD come back with their headers and no
 * invented body.
 */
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

const PATH = "/api/media/response-audio/msg-1";

test("range, if-range and if-none-match are forwarded and statuses pass through", async (t) => {
  const seen: Record<string, string | null>[] = [];
  let reply = (): Response => new Response(null);
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ ok: true });
    if (url.pathname === "/openapi.json") return Response.json({
      paths: { "/v1/media/response-audio/{assistant_message_id}": { get: {}, head: {} } }, components: { schemas: {} },
    });
    const h = new Headers(init?.headers);
    seen.push({ path: url.pathname, method: init?.method ?? "GET", range: h.get("range"),
      ifRange: h.get("if-range"), inm: h.get("if-none-match") });
    return reply();
  });

  reply = () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 206, headers: {
    "Content-Type": "audio/wav", "Content-Range": "bytes 4-7/100", "Accept-Ranges": "bytes", ETag: '"e"' } });
  const part = await app.request(PATH, { headers: { Range: "bytes=4-7", "If-Range": '"e"' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), "bytes 4-7/100");
  assert.deepEqual(new Uint8Array(await part.arrayBuffer()), new Uint8Array([1, 2, 3, 4]));
  assert.equal(seen.at(-1)?.path, "/v1/media/response-audio/msg-1");
  assert.equal(seen.at(-1)?.range, "bytes=4-7");
  assert.equal(seen.at(-1)?.ifRange, '"e"');

  reply = () => new Response(null, { status: 416, headers: { "Content-Type": "audio/wav", "Content-Range": "bytes */100" } });
  const bad = await app.request(PATH, { headers: { Range: "bytes=200-" } });
  assert.equal(bad.status, 416);
  assert.equal(bad.headers.get("content-range"), "bytes */100");

  reply = () => new Response(null, { status: 304, headers: { ETag: '"e"' } });
  const same = await app.request(PATH, { headers: { "If-None-Match": '"e"' } });
  assert.equal(same.status, 304);
  assert.equal(seen.at(-1)?.inm, '"e"');
  assert.equal(await same.text(), "");

  // A 204 has no Content-Type, so it was once re-encoded as JSON and failed.
  reply = () => new Response(null, { status: 204 });
  const empty = await app.request(PATH);
  assert.equal(empty.status, 204);
  assert.equal(empty.body, null);

  reply = () => new Response(null, { status: 200, headers: {
    "Content-Type": "audio/wav", "Content-Length": "100", "Accept-Ranges": "bytes" } });
  const head = await app.request(PATH, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(seen.at(-1)?.method, "HEAD");
  assert.equal(head.headers.get("accept-ranges"), "bytes");
});
