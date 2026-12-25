import assert from "node:assert/strict";
import { createServer } from "node:http";
import { connect } from "node:net";
import { once } from "node:events";
import { test } from "node:test";

test("tenant voice WebSocket upgrade strips /api and preserves the path", async () => {
  let seenPath = "";
  const upstream = createServer();
  upstream.on("upgrade", (request, socket) => {
    seenPath = request.url ?? "";
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
    socket.end();
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const address = upstream.address();
  assert(address && typeof address !== "string");
  process.env.BAWTHUB_VOICE_BACKEND_URL = `http://127.0.0.1:${address.port}`;
  const { createVoiceUpgradeHandler } = await import("./voice-proxy");
  const frontend = createServer();
  frontend.on("upgrade", createVoiceUpgradeHandler(async () => true));
  frontend.listen(0, "127.0.0.1");
  await once(frontend, "listening");
  const publicAddress = frontend.address();
  assert(publicAddress && typeof publicAddress !== "string");
  try {
    const socket = connect(publicAddress.port, "127.0.0.1");
    await once(socket, "connect");
    socket.write(
      "GET /api/v1/tts/chat/turns?bot=demo HTTP/1.1\r\n" +
      "Host: tenant.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
    );
    let response = "";
    for await (const chunk of socket) response += chunk.toString();
    assert.match(response, /101 Switching Protocols/);
    assert.equal(seenPath, "/v1/tts/chat/turns?bot=demo");
  } finally {
    frontend.closeAllConnections();
    frontend.close();
    upstream.closeAllConnections();
    upstream.close();
    delete process.env.BAWTHUB_VOICE_BACKEND_URL;
  }
});
