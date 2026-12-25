import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { connect, type Socket } from "node:net";
import { once } from "node:events";
import { test } from "node:test";

// TASK-3076: the dev autoload waits for zero live calls before it replaces the
// frontend container, because a call's realtime socket runs through it.
test("an open realtime socket counts as a live call until it closes; other voice sockets do not", async () => {
  const upstream = createServer();
  const upstreamSockets = new Set<{ destroy(): void }>();
  upstream.on("upgrade", (_request, socket) => {
    upstreamSockets.add(socket);
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const address = upstream.address();
  assert(address && typeof address !== "string");
  process.env.BAWTHUB_VOICE_BACKEND_URL = `http://127.0.0.1:${address.port}`;
  const { createVoiceUpgradeHandler, liveCallCount } = await import("./voice-proxy");
  const frontend = createServer();
  frontend.on("upgrade", createVoiceUpgradeHandler(async () => true));
  frontend.listen(0, "127.0.0.1");
  await once(frontend, "listening");
  const publicAddress = frontend.address();
  assert(publicAddress && typeof publicAddress !== "string");

  const open = async (path: string, allowHalfOpen = false): Promise<Socket> => {
    const socket = connect({ port: publicAddress.port, host: "127.0.0.1", allowHalfOpen });
    await once(socket, "connect");
    socket.write(
      `GET ${path} HTTP/1.1\r\nHost: tenant.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
    );
    await once(socket, "data");
    return socket;
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
  try {
    assert.equal(liveCallCount(), 0);
    const call = await open("/api/v1/realtime");
    const tts = await open("/api/v1/tts/chat/turns?bot=demo");
    assert.equal(liveCallCount(), 1);
    tts.destroy();
    await settle();
    assert.equal(liveCallCount(), 1);
    call.destroy();
    await settle();
    assert.equal(liveCallCount(), 0);

    // The voice backend ending the call counts it down even when the caller's
    // side never answers with its own FIN (a proxy hop holding it half-open).
    const ended = await open("/api/v1/realtime", true);
    assert.equal(liveCallCount(), 1);
    for (const socket of upstreamSockets) socket.destroy();
    await settle();
    assert.equal(liveCallCount(), 0);
    ended.destroy();
  } finally {
    frontend.closeAllConnections();
    frontend.close();
    for (const socket of upstreamSockets) socket.destroy();
    upstream.closeAllConnections();
    upstream.close();
    delete process.env.BAWTHUB_VOICE_BACKEND_URL;
  }
});

test("the live-call count answers only loopback callers", async () => {
  const { liveCallRoutes, LIVE_CALLS_PATH } = await import("./voice-proxy");
  const routes = liveCallRoutes();
  const ask = (remoteAddress: string) =>
    routes.fetch(new Request(`http://tenant.example${LIVE_CALLS_PATH}`), {
      incoming: { socket: { remoteAddress } } as unknown as IncomingMessage,
    });
  for (const loopback of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
    const res = await ask(loopback);
    assert.equal(res.status, 200, loopback);
    assert.deepEqual(await res.json(), { calls: 0 });
  }
  for (const remote of ["172.18.0.5", "10.0.0.9", "::ffff:10.0.0.9", ""]) {
    assert.equal((await ask(remote)).status, 404, remote);
  }
});
