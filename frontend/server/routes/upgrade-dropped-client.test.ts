import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { connect, type Socket } from "node:net";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { createOriginUpgradeHandler } from "../lib/originRequest";
import { parseOriginPolicy } from "../lib/originGuard";

// Node takes its own error listener off a socket before it emits "upgrade". An
// unhandled reset there ends the process, which node:test reports as a failure.

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function listen(t: TestContext, server: Server): Promise<number> {
  // closeAllConnections leaves upgraded sockets open, which would hang a failed run.
  const sockets = new Set<Socket>();
  server.on("connection", (socket) => sockets.add(socket));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  return address.port;
}

async function openUpgrade(port: number, headers: string[]) {
  const client = connect(port, "127.0.0.1");
  await once(client, "connect");
  client.write([
    "GET /api/v1/realtime HTTP/1.1", "Host: tenant.example", "Connection: Upgrade", "Upgrade: websocket",
    "Sec-WebSocket-Version: 13", ...headers, "", "",
  ].join("\r\n"));
  return client;
}

test("a client that resets before a foreign-origin refusal does not crash the server", { timeout: 10_000 }, async (t) => {
  const asked = deferred<void>();
  const answer = deferred<boolean>();
  const server = createServer((_request, response) => response.end("alive"));
  const handler = createOriginUpgradeHandler(parseOriginPolicy({}, true), () => {
    asked.resolve();
    return answer.promise;
  }, () => assert.fail("a foreign origin is never forwarded"));
  const closed = deferred<void>();
  server.on("upgrade", (request, socket, head) => {
    socket.once("close", () => closed.resolve());
    void handler(request, socket, head);
  });
  const port = await listen(t, server);
  const client = await openUpgrade(port, ["Origin: https://evil.example", "X-Forwarded-Host: evil.example"]);
  await asked.promise;
  client.resetAndDestroy();
  await once(client, "close");
  answer.resolve(false);
  await closed.promise;
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "alive");
});

test("a client that resets before the voice backend answers does not crash the server or strand the backend", { timeout: 10_000 }, async (t) => {
  const reached = deferred<void>();
  const released = deferred<void>();
  const upstream = createServer();
  upstream.on("upgrade", (_request, socket) => {
    // Never answers.
    socket.on("error", () => {});
    socket.once("close", () => released.resolve());
    socket.once("end", () => socket.end());
    socket.resume();
    reached.resolve();
  });
  process.env.BAWTHUB_VOICE_BACKEND_URL = `http://127.0.0.1:${await listen(t, upstream)}`;
  t.after(() => { delete process.env.BAWTHUB_VOICE_BACKEND_URL; });
  const { createVoiceUpgradeHandler, liveCallCount } = await import("./voice-proxy");
  const server = createServer((_request, response) => response.end("alive"));
  server.on("upgrade", createOriginUpgradeHandler(parseOriginPolicy({}, true), async () => false, createVoiceUpgradeHandler(async () => true)));
  const port = await listen(t, server);
  const client = await openUpgrade(port, ["Origin: https://tenant.example"]);
  await reached.promise;
  assert.equal(liveCallCount(), 1);
  client.resetAndDestroy();
  await released.promise;
  assert.equal(liveCallCount(), 0);
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "alive");
});
