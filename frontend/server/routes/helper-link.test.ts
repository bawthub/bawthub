/** TASK-4948: a helper PC's sockets reach the ops service with its key and nothing else. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { createHelperLinkUpgrade, isHelperLink } from "./helper-link";

test("only the three helper paths are passed on", () => {
  for (const path of ["pair", "link", "stream?id=a"]) assert.equal(isHelperLink(`/api/helper-pcs/${path}`), true);
  for (const path of ["/api/helper-pcs", "/api/helper-pcs/link/x", "/api/helper-pcs/../chat", undefined]) assert.equal(isHelperLink(path), false);
});

test("bytes and the key pass both ways, and a refusal reaches the PC", async () => {
  const seen: [string | undefined, IncomingHttpHeaders][] = [];
  const ops = new WebSocketServer({ port: 0, host: "127.0.0.1", verifyClient: ({ req }, done) => done(req.headers.authorization === "Bearer key", 401) });
  ops.on("connection", (ws, request) => {
    seen.push([request.url, request.headers]);
    ws.on("message", (data, binary) => ws.send(data, { binary }));
  });
  await once(ops, "listening");
  const web = createServer();
  web.on("upgrade", createHelperLinkUpgrade(`http://127.0.0.1:${(ops.address() as AddressInfo).port}`));
  web.listen(0, "127.0.0.1");
  await once(web, "listening");
  const dial = (key: string) => new WebSocket(`ws://127.0.0.1:${(web.address() as AddressInfo).port}/api/helper-pcs/stream?id=a`, {
    headers: { authorization: `Bearer ${key}`, cookie: "session=secret", "x-forwarded-user": "sam", "x-forwarded-for": "198.51.100.9, 192.0.2.7" },
  });
  try {
    const helper = dial("key");
    await once(helper, "open");
    const sent = Buffer.alloc(200_000, 7);
    helper.send(sent);
    const [back, binary] = await once(helper, "message");
    assert.equal(binary, true);
    assert.equal(sent.equals(back as Buffer), true);
    assert.equal(seen[0][0], "/api/helper-pcs/stream?id=a");
    assert.equal(seen[0][1].cookie ?? seen[0][1]["x-forwarded-user"], undefined);
    assert.equal(seen[0][1]["x-forwarded-for"], "198.51.100.9, 192.0.2.7, 127.0.0.1"); // Nearest last.
    helper.terminate();

    const [, refused] = await once(dial("wrong").on("error", () => {}), "unexpected-response");
    assert.equal(refused.statusCode, 401);
  } finally {
    web.closeAllConnections();
    web.close();
    for (const client of ops.clients) client.terminate();
    ops.close();
  }
});
