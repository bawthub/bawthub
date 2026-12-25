import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { Hono } from "hono";
import { compressJson } from "./compressJson";

const rows = Array.from({ length: 200 }, (_, id) => ({ id, title: "sample row" }));
const app = new Hono();
app.use("/api/*", compressJson());
app.get("/api/rows", (c) => c.json(rows));
app.get("/api/events", (c) => c.body("data: x\n\n".repeat(400), 200, { "Content-Type": "text/event-stream" }));
app.get("/api/encoded", (c) => c.body("y".repeat(4_000), 200, { "Content-Type": "application/json", "Content-Encoding": "br" }));

const get = (path: string, encoding = "gzip") => app.request(path, { headers: { "Accept-Encoding": encoding } });

test("a large JSON answer is gzipped and says so to caches", async () => {
  const res = await get("/api/rows");
  assert.equal(res.headers.get("Content-Encoding"), "gzip");
  assert.equal(res.headers.get("Vary"), "Accept-Encoding");
  assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(await res.arrayBuffer())).toString()), rows);
});

test("a client that can't decompress gets plain JSON", async () => {
  const res = await get("/api/rows", "identity");
  assert.equal(res.headers.get("Content-Encoding"), null);
  assert.deepEqual(await res.json(), rows);
});

test("event streams and already encoded answers pass through", async () => {
  assert.equal((await get("/api/events")).headers.get("Content-Encoding"), null);
  assert.equal((await get("/api/encoded")).headers.get("Content-Encoding"), "br");
});
