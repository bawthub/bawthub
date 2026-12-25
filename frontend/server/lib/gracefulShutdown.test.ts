import assert from "node:assert/strict";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { gracefulShutdown } from "./gracefulShutdown";

async function listening(handler: RequestListener): Promise<{ server: Server; url: string }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test("streams end cleanly, a request in progress finishes, new ones are refused, then it exits", async () => {
  let answer = () => {};
  let arrived = () => {};
  const inProgress = new Promise<void>((resolve) => { arrived = resolve; });
  const { server, url } = await listening((req, res) => {
    if (req.url === "/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: 1\n\n");
      return;
    }
    answer = () => res.end("done");
    arrived();
  });
  let exits = 0;
  let exited = () => {};
  const exit = new Promise<void>((resolve) => { exited = resolve; });
  const stop = gracefulShutdown([server], () => { exits += 1; exited(); }, 60_000);

  const events = await fetch(`${url}/events`, { headers: { accept: "text/event-stream" } });
  const slow = fetch(`${url}/slow`, { method: "POST" });
  await inProgress;
  stop();
  stop();
  assert.equal(await events.text(), "data: 1\n\n");
  await assert.rejects(fetch(`${url}/slow`));
  assert.equal(exits, 0);
  answer();
  assert.equal(await (await slow).text(), "done");
  await exit;
  assert.equal(exits, 1);
});

test("a request that never finishes is cut off after the grace period", async () => {
  let arrived = () => {};
  const inProgress = new Promise<void>((resolve) => { arrived = resolve; });
  const { server, url } = await listening(() => arrived());
  let exited = () => {};
  const exit = new Promise<void>((resolve) => { exited = resolve; });
  const stop = gracefulShutdown([server], exited, 20);
  const hanging = fetch(url).catch(() => null);
  await inProgress;
  stop();
  await exit;
  server.closeAllConnections();
  assert.equal(await hanging, null);
});
