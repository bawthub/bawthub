/** TASK-5062: a computer out of memory must not report somebody else's site as down. */
import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { runOne } from "./systemHealth";
import { memoryStarved } from "./systemHealth/computerMemory";

const pressure = (avg10: number, avg60: number) =>
  `some avg10=90.00 avg60=90.00 avg300=1.00 total=1\nfull avg10=${avg10.toFixed(2)} avg60=${avg60.toFixed(2)} avg300=0.00 total=1\n`;

async function check(answer: RequestListener, starved: boolean) {
  const server = createServer(answer);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const target = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  try {
    return await runOne(
      { id: "c1", slug: "sample.http", name: "Sample", group: "sample", kind: "http", target, config: { timeoutMs: 150 }, enabled: true, critical: false, position: 0 },
      {} as never, async () => ({ providers: new Map(), complete: false }), () => starved);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
const silent: RequestListener = () => {};
const halfAnAnswer: RequestListener = (_req, res) => { res.writeHead(200); res.write("{"); };

test("no answer while this computer is out of memory is not an outage", async () => {
  for (const answer of [silent, halfAnAnswer]) {
    const verdict = await check(answer, true);
    assert.equal(verdict.unobserved, true);
    assert.equal(verdict.reason, "Not checked: this computer is out of memory");
  }
});

test("no answer on a healthy computer still is", async () => {
  for (const answer of [silent, halfAnAnswer]) {
    assert.deepEqual(await check(answer, false), { status: "down", reason: "unreachable (timed out)" });
  }
});

test("a real error answer counts even then", async () => {
  const verdict = await check((_req, res) => { res.writeHead(503); res.end(); }, true);
  assert.equal(verdict.status, "down");
  assert.equal(verdict.unobserved, undefined);
});

test("out of memory: almost none left, or everything stood still for it", () => {
  assert.equal(memoryStarved(0.03, ""), true);
  assert.equal(memoryStarved(0.3, pressure(25, 5)), true);
  assert.equal(memoryStarved(0.3, pressure(0, 15)), true, "it has only just ended");
  assert.equal(memoryStarved(0.3, pressure(2, 1)), false);
  assert.equal(memoryStarved(0.3, ""), false);
});
