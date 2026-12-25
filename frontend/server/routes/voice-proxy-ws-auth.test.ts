// TASK-2206: a voice WebSocket upgrade must pass the same guards as Hono's
// /api/* routes before it reaches the backend.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { createUserGuard, type SessionSource } from "../lib/identity/userGuard";
import type { UserDirectory } from "../lib/identity/userDirectory";
import { routeGuard } from "../middleware/routeGuard";
import { createServiceAuth } from "../middleware/serviceAuth";

const directory: UserDirectory = {
  has: async (id) => id === "alice", size: async () => 1, list: async () => [], invalidate: () => {},
};
// The fake session store: a "session=good" cookie is a signed-in user.
const sessions: SessionSource = {
  sessionUser: async (c) =>
    (c.req.header("cookie") ?? "").includes("session=good")
      ? { status: "user", user: { entityId: "alice", email: null, role: null } }
      : { status: "none" },
};

let upstream: Server;
let upstreamHits = 0;
let upstreamUser: string | undefined;
let upstreamCookie: string | undefined;
let mod: typeof import("./voice-proxy");

before(async () => {
  upstream = createServer();
  upstream.on("upgrade", (request, socket) => {
    upstreamHits += 1;
    upstreamUser = request.headers["x-bawthub-voice-user"] as string | undefined;
    upstreamCookie = request.headers.cookie;
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSet-Cookie: session=other\r\n\r\n");
    socket.end();
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const address = upstream.address();
  assert(address && typeof address !== "string");
  process.env.BAWTHUB_VOICE_BACKEND_URL = `http://127.0.0.1:${address.port}`;
  mod = await import("./voice-proxy");
});

after(() => {
  upstream.closeAllConnections();
  upstream.close();
  delete process.env.BAWTHUB_VOICE_BACKEND_URL;
});

function gate(pin?: string, signIn = true) {
  const app = new Hono<AppEnv>();
  app.use("*", createServiceAuth({ sessions: signIn }));
  app.use("*", createUserGuard(directory, { NODE_ENV: "development" }, signIn ? sessions : null, () => ["10.1.2.3"]));
  app.use("*", routeGuard);
  app.all("*", (c) => {
    if (pin) c.header("x-bawthub-voice-user", pin);
    return c.body(null, 204);
  });
  return app;
}

async function upgrade(
  sessionsOn: boolean,
  cookie: string | null,
  host = "tenant.example",
  override?: ReturnType<typeof mod.createVoiceUpgradeHandler>,
  extra = "",
): Promise<string> {
  const handler = override ?? mod.createVoiceUpgradeHandler(mod.honoGateAdmission(gate(undefined, sessionsOn)));
  const frontend = createServer();
  frontend.on("upgrade", handler);
  frontend.listen(0, "127.0.0.1");
  await once(frontend, "listening");
  const address = frontend.address();
  assert(address && typeof address !== "string");
  try {
    const socket = connect(address.port, "127.0.0.1");
    await once(socket, "connect");
    socket.write(
      `GET /api/v1/realtime HTTP/1.1\r\nHost: ${host}\r\n` + "Connection: Upgrade\r\nUpgrade: websocket\r\n" +
      (cookie ? `Cookie: ${cookie}\r\n` : "") + extra +
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
    );
    let response = "";
    for await (const chunk of socket) response += chunk.toString();
    return response;
  } finally {
    frontend.closeAllConnections();
    frontend.close();
  }
}

test("sessions on: an unauthenticated upgrade is refused with 401 and never reaches the backend", async () => {
  const before = upstreamHits;
  assert.match(await upgrade(true, null), /^HTTP\/1\.1 401/);
  assert.match(await upgrade(true, "session=bad"), /^HTTP\/1\.1 401/);
  assert.equal(upstreamHits, before);
});

test("sessions on: an upgrade with a valid session is proxied", async () => {
  const before = upstreamHits;
  const response = await upgrade(true, "session=good");
  assert.match(response, /101 Switching Protocols/);
  assert.equal(upstreamHits, before + 1);
  // The sign-in cookie stays here, and the voice backend can't set one (F157).
  assert.equal(upstreamCookie, undefined);
  assert.doesNotMatch(response, /set-cookie/i);
});

test("sessions on: a malformed Host is refused with 401 instead of crashing", async () => {
  const before = upstreamHits;
  assert.match(await upgrade(true, "session=good", "bad host"), /^HTTP\/1\.1 401/);
  assert.equal(upstreamHits, before);
});

test("sessions on: a synchronously throwing admission fails closed", async () => {
  const handler = mod.createVoiceUpgradeHandler(() => { throw new Error("boom"); });
  assert.match(await upgrade(true, null, "tenant.example", handler), /^HTTP\/1\.1 401/);
});

test("sessions off: an upgrade needs a chosen user, as every other voice route does", async () => {
  const before = upstreamHits;
  assert.match(await upgrade(false, null), /^HTTP\/1\.1 401/);
  assert.match(await upgrade(false, "bawthub-subject=nobody"), /^HTTP\/1\.1 401/);
  assert.equal(upstreamHits, before);
  assert.match(await upgrade(false, "bawthub-subject=alice"), /101 Switching Protocols/);
});

test("the pinned voice user comes only from the gate, never the caller (TASK-2373)", async () => {
  const spoof = "X-Bawthub-Voice-User: bob\r\n";
  const pinned = mod.createVoiceUpgradeHandler(mod.honoGateAdmission(gate("alice")));
  assert.match(await upgrade(true, "session=good", "tenant.example", pinned, spoof), /101 Switching Protocols/);
  assert.equal(upstreamUser, "alice");
  assert.match(await upgrade(true, "session=good", "tenant.example", undefined, spoof), /101 Switching Protocols/);
  assert.equal(upstreamUser, undefined);
  assert.match(await upgrade(false, "bawthub-subject=alice", "tenant.example", undefined, spoof), /101 Switching Protocols/);
  assert.equal(upstreamUser, undefined);
});
