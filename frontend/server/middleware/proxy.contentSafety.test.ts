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

test("binary and textual passthroughs retain exact bytes and file headers with sandbox/nosniff", async (t) => {
  let mime = "image/svg+xml";
  const bytes = new Uint8Array([0x3c, 0x78, 0x3e, 0xff, 0x80]);
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ ok: true });
    if (url.pathname === "/openapi.json") return Response.json({
      paths: { "/v1/uploads/{id}": { get: {} } }, components: { schemas: {} },
    });
    return new Response(bytes, { status: 206, headers: {
      "Content-Type": mime, "Content-Length": "5", "Content-Disposition": 'attachment; filename="file"',
      "Content-Range": "bytes 0-4/8", "Accept-Ranges": "bytes", ETag: '"same"',
      "Cache-Control": "public, max-age=100", "Last-Modified": "Wed, 01 Jan 2025 00:00:00 GMT",
    } });
  });
  for (mime of ["image/webp", "audio/mpeg", "video/mp4", "image/svg+xml", "text/xml",
    "application/xml", "application/xslt+xml", "text/html; marker=json", "text/plain"]) {
    const response = await app.request("/api/chat/proxy/v1/uploads/fixture");
    assert.equal(response.status, 206, mime);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes, mime);
    for (const [name, value] of Object.entries({
      "content-type": mime, "content-length": "5", "content-disposition": 'attachment; filename="file"',
      "content-range": "bytes 0-4/8", "accept-ranges": "bytes", etag: '"same"',
      "cache-control": "public, max-age=100", "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
    })) assert.equal(response.headers.get(name), value, `${mime}: ${name}`);
  }
  mime = "application/pdf";
  const pdf = await app.request("/api/chat/proxy/v1/uploads/fixture");
  assert.equal(pdf.headers.get("x-content-type-options"), "nosniff");
  assert.equal(pdf.headers.get("content-security-policy"), null);
  assert.deepEqual(new Uint8Array(await pdf.arrayBuffer()), bytes);
});

test("JSON stays JSON, while SSE stays streamed with its transport headers", async (t) => {
  let mime = "application/json";
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ ok: true });
    if (url.pathname === "/openapi.json") return Response.json({ paths: {}, components: { schemas: {} } });
    return new Response(mime === "application/json" ? '{"ok":true}' : "data: hi\n\n", { headers: { "Content-Type": mime } });
  });
  const json = await app.request("/api/chat/proxy/v1/uploads/fixture");
  assert.deepEqual(await json.json(), { ok: true });
  assert.equal(json.headers.get("content-security-policy"), null);
  assert.equal(json.headers.get("x-content-type-options"), "nosniff");
  mime = "text/event-stream";
  const events = await app.request("/api/chat/proxy/v1/uploads/fixture");
  assert.equal(await events.text(), "data: hi\n\n");
  assert.equal(events.headers.get("cache-control"), "no-cache, no-transform");
  assert.equal(events.headers.get("x-accel-buffering"), "no");
  assert.equal(events.headers.get("x-content-type-options"), "nosniff");
});
