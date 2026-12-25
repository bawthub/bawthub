import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { Hono } from "hono";
import { WebSocket } from "ws";
import type { AppEnv } from "./env";
import { createStreamUpgradeHandler } from "./streamSocket";

async function serveStream(t: TestContext) {
  const live: { cancelled: number; send: (text: string) => void; end: () => void } = { cancelled: 0, send: () => {}, end: () => {} };
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => (c.req.header("cookie") === "session=good" ? next() : c.json({}, 401)));
  app.get("/api/plain", (c) => c.json({}));
  app.get("/api/events", (c) => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        live.send = (text) => controller.enqueue(encoder.encode(text));
        live.end = () => controller.close();
        live.send(`event: hello\ndata: ${c.req.query("user")}\n\n`);
      },
      cancel: () => { live.cancelled += 1; },
    });
    return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
  });
  const server = createServer();
  const upgrade = createStreamUpgradeHandler(app);
  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => {});
    void upgrade(request, socket, head);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert(address && typeof address !== "string");
  const open = (path: string, cookie = "session=good") =>
    new WebSocket(`ws://127.0.0.1:${address.port}${path}`, { headers: { cookie } });
  return { live, open };
}

const text = async (ws: WebSocket) => String((await once(ws, "message"))[0]);

test("a signed-in caller reads the route's own stream, and the end of the stream closes the socket", { timeout: 10_000 }, async (t) => {
  const { live, open } = await serveStream(t);
  const ws = open("/api/events?user=alice");
  assert.equal(await text(ws), "event: hello\ndata: alice\n\n");
  live.send(": keepalive\n\n");
  assert.equal(await text(ws), ": keepalive\n\n");
  live.end();
  await once(ws, "close");
});

test("hanging up stops the route's stream", { timeout: 10_000 }, async (t) => {
  const { live, open } = await serveStream(t);
  for (const leave of ["close", "terminate"] as const) {
    const before = live.cancelled;
    const ws = open("/api/events?user=alice");
    await text(ws);
    ws[leave]();
    while (live.cancelled === before) await new Promise((next) => setTimeout(next, 5));
  }
});

test("a refused caller, a missing route and an answer that is no stream never open", { timeout: 10_000 }, async (t) => {
  const { open } = await serveStream(t);
  for (const [path, cookie, status] of [
    ["/api/events", "", 401], ["/api/none", "session=good", 404], ["/api/plain", "session=good", 404],
  ] as const) {
    const ws = open(path, cookie);
    ws.on("error", () => {});
    const [, response] = await once(ws, "unexpected-response");
    assert.equal(response.statusCode, status, path);
  }
});
