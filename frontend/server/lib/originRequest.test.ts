import assert from "node:assert/strict";
import test from "node:test";
import { Duplex } from "node:stream";
import type { IncomingMessage } from "node:http";
import { Hono } from "hono";
import type { AppEnv } from "./env";
import { isTrustedProxy } from "./auth/clientIp";
import { contextRequestHost, createOriginUpgradeHandler, createProxyTrustReader } from "./originRequest";
import { parseOriginPolicy } from "./originGuard";

test("only configured socket peers vouch for forwarded metadata, with safe failure fallback", async () => {
  const trust = createProxyTrustReader(async () => ({ trustedProxies: ["192.0.2.0/24", "2001:db8::/32"] }));
  assert.equal(await trust("192.0.2.12"), true);
  assert.equal(await trust("::ffff:192.0.2.12"), true);
  assert.equal(await trust("2001:db8::1"), true);
  assert.equal(await trust("198.51.100.1"), false);
  assert.equal(await trust(null), false);
  assert.equal(await trust("malformed"), false);
  assert.equal(isTrustedProxy("127.0.0.1", []), false, "loopback is not implicitly trusted");
  assert.equal(isTrustedProxy("192.0.2.12", ["192.0.2.0/33"]), false);
  assert.equal(await createProxyTrustReader(async () => { throw new Error("outage"); })("192.0.2.12"), false);
});

test("route-local origin checks use the same server-owned trust decision", async () => {
  const app = new Hono<AppEnv>();
  app.get("/:trusted", (c) => {
    c.set("trustedForwardedHeaders", c.req.param("trusted") === "yes");
    return c.json({ host: contextRequestHost(c) });
  });
  const headers = { host: "actual.example.test", "x-forwarded-host": "forwarded.example.test, proxy" };
  assert.deepEqual(await (await app.request("/no", { headers })).json(), { host: "actual.example.test" });
  assert.deepEqual(await (await app.request("/yes", { headers })).json(), { host: "forwarded.example.test" });
});

async function upgrade(origin: string, forwardedHost: string | undefined, trusted: boolean, host = "actual.example.test") {
  const writes: string[] = [];
  let admitted = false;
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, done) { writes.push(chunk.toString()); done(); },
  });
  const head = Buffer.from("upgrade head");
  const request = { headers: { origin, host, "x-forwarded-host": forwardedHost },
    socket: { remoteAddress: "192.0.2.12" } } as unknown as IncomingMessage;
  const handler = createOriginUpgradeHandler(parseOriginPolicy({}, true), async (peer) => {
    assert.equal(peer, "192.0.2.12");
    assert.equal(socket.isPaused(), true, "pause before awaiting settings");
    await Promise.resolve();
    return trusted;
  }, (req, actualSocket, actualHead) => {
    assert.equal(req, request);
    assert.equal(actualSocket, socket);
    assert.equal(actualHead, head);
    admitted = true;
  });
  await handler(request, socket, head);
  socket.destroy();
  return { admitted, response: writes.join("") };
}

test("async upgrade admission keeps same-origin working without trusting forged XFH", async () => {
  assert.equal((await upgrade("https://actual.example.test", "evil.example", false)).admitted, true);
  const refused = await upgrade("https://evil.example", "evil.example", false);
  assert.equal(refused.admitted, false);
  assert.match(refused.response, /403 Forbidden/);
  assert.equal((await upgrade("https://forwarded.example.test", "forwarded.example.test", true)).admitted, true);
  assert.equal((await upgrade("https://actual.example.test", undefined, false)).admitted, true);
  assert.equal((await upgrade("https://evil.example", undefined, false)).admitted, false);
});
