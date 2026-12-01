import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

// TASK-2429 regression. A peer that sends `Connection: close` and closes the
// socket while the response body is paused by backpressure made Node 24's
// bundled undici throw from a socket 'end' handler, killing the server. The
// child streams responses to a slow reader through the global fetch; it must
// finish every one and exit 0 once installHttpDispatcher is loaded.
const CHILD = `
import http from "node:http";
${process.env.TASK_2429_WITHOUT_FIX ? "" : 'await import("./installHttpDispatcher.ts");'}
const body = Buffer.alloc(400_000, 7);
const server = http.createServer((_req, res) => {
  res.writeHead(200, { "content-length": body.length, connection: "close" });
  let off = 0;
  const step = () => {
    if (off >= body.length) return res.end();
    const n = 16_384 + Math.floor(Math.random() * 65_536);
    res.write(body.subarray(off, off + n));
    off += n;
    setImmediate(step);
  };
  step();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = "http://127.0.0.1:" + server.address().port + "/";
for (let i = 0; i < 40; i++) {
  const reader = (await fetch(url, { headers: { connection: "close" } })).body.getReader();
  await new Promise((r) => setTimeout(r, 50));
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    await new Promise((r) => setTimeout(r, Math.random() < 0.5 ? 0 : 1));
  }
  if (n !== body.length) throw new Error("short body " + n);
}
server.close();
`;

test("a peer closing a paused response body does not kill the process", () => {
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", CHILD], {
    cwd: path.dirname(new URL(import.meta.url).pathname),
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(result.status, 0, result.stderr);
});
