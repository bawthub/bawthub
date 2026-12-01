import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { connect } from "node:net";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { deriveVoiceProxyToken } from "../lib/auth/voiceProxyToken";

// TASK-2235: WebSocket upgrades get the same inject/strip rules as HTTP.
const HEADER = "x-bawthub-voice-proxy-token";
const TOKEN = "w".repeat(40);
const tokenFile = join(mkdtempSync(join(tmpdir(), "voice-proxy-ws-")), "token");
writeFileSync(tokenFile, TOKEN);

let seen: IncomingHttpHeaders | null = null;
const upstream = createServer();
upstream.on("upgrade", (request, socket) => {
  seen = request.headers;
  socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
  socket.end();
});
const frontend = createServer();
let frontendPort = 0;

before(async () => {
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const address = upstream.address();
  assert(address && typeof address !== "string");
  process.env.BAWTHUB_VOICE_BACKEND_URL = `http://127.0.0.1:${address.port}`;
  const { forwardVoiceUpgrade } = await import("./voice-proxy");
  frontend.on("upgrade", forwardVoiceUpgrade);
  frontend.listen(0, "127.0.0.1");
  await once(frontend, "listening");
  const publicAddress = frontend.address();
  assert(publicAddress && typeof publicAddress !== "string");
  frontendPort = publicAddress.port;
});

after(() => {
  frontend.closeAllConnections();
  frontend.close();
  upstream.closeAllConnections();
  upstream.close();
  delete process.env.BAWTHUB_VOICE_BACKEND_URL;
  delete process.env.BAWTHUB_VOICE_PROXY_TOKEN_FILE;
  delete process.env.BAWTHUB_VOICE_PROXY_AUTH_MODE;
});

afterEach(() => {
  delete process.env.BAWTHUB_VOICE_PROXY_AUTH_MODE;
});

async function upgrade(sent?: string): Promise<string> {
  seen = null;
  const socket = connect(frontendPort, "127.0.0.1");
  await once(socket, "connect");
  socket.write(
    "GET /api/v1/realtime HTTP/1.1\r\nHost: tenant.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
    (sent ? `${HEADER}: ${sent}\r\n` : "") +
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
  );
  let response = "";
  for await (const chunk of socket) response += chunk.toString();
  return response;
}

test("unconfigured proxy strips a caller-supplied token and injects none", async () => {
  delete process.env.BAWTHUB_VOICE_PROXY_TOKEN_FILE;
  assert.match(await upgrade(TOKEN), /101 Switching Protocols/);
  assert.equal(seen?.[HEADER], undefined);
});

test("configured proxy replaces a forged token with its own", async () => {
  process.env.BAWTHUB_VOICE_PROXY_TOKEN_FILE = tokenFile;
  for (const [mode, expected] of [[undefined, TOKEN], ["legacy", TOKEN], ["derived-v1", deriveVoiceProxyToken(TOKEN)]]) {
    if (mode === undefined) delete process.env.BAWTHUB_VOICE_PROXY_AUTH_MODE;
    else process.env.BAWTHUB_VOICE_PROXY_AUTH_MODE = mode;
    assert.match(await upgrade("forged".repeat(8)), /101 Switching Protocols/);
    assert.equal(seen?.[HEADER], expected);
  }
});

test("configured but invalid mode refuses the upgrade", async () => {
  process.env.BAWTHUB_VOICE_PROXY_TOKEN_FILE = tokenFile;
  process.env.BAWTHUB_VOICE_PROXY_AUTH_MODE = "invalid";
  assert.match(await upgrade(TOKEN), /503 Service Unavailable/);
  assert.equal(seen, null);
});

test("configured but unreadable token refuses the upgrade", async () => {
  process.env.BAWTHUB_VOICE_PROXY_TOKEN_FILE = join(tmpdir(), "missing-voice-proxy-ws-token");
  assert.match(await upgrade(), /503 Service Unavailable/);
  assert.equal(seen, null);
});
