import assert from "node:assert/strict";
import test from "node:test";
import { MAX_WAIT_MS, NULL_TAG, OutputArbiter, type ArbiterDeps } from "./outputArbiter";

function rig({ grant = true, ack = "auto" }: { grant?: boolean | "manual"; ack?: "auto" | "manual" } = {}) {
  let clock = 0;
  let nextToken = 1;
  let buffered = 0;
  /** Frames written that the sink has not yet reported played out. */
  let pending = false;
  const log = {
    stops: [] as string[],
    released: [] as (number | null)[],
    decoded: [] as { socket: string; tag: string; page: number }[],
    played: [] as number[],
    flushes: 0,
  };
  const acks: string[] = [];
  const grants: { turnId: string | null; resolve: (t: number | null) => void }[] = [];
  const deps: ArbiterDeps = {
    acquire: (turnId) =>
      grant === "manual"
        ? new Promise((resolve) => grants.push({ turnId, resolve }))
        : Promise.resolve(grant ? nextToken++ : null),
    release: (token) => log.released.push(token),
    sendStop: (socket, turnId) => log.stops.push(`${socket}:${turnId}`),
    decode: (socket, tag, page) => {
      log.decoded.push({ socket, tag, page: page[0] });
      if (ack === "auto") queueMicrotask(() => arbiter.decoded(tag));
      else acks.push(tag);
    },
    flushOutput: () => { log.flushes++; buffered = 0; pending = false; },
    play: (frame) => { log.played.push(frame[0]); pending = true; },
    sinkIdle: () => !pending && buffered <= 0.05,
    now: () => clock,
  };
  const arbiter = new OutputArbiter(deps);
  const page = (n: number) => new Uint8Array([n]);
  /** Every tag the decoder saw for a page byte. */
  const tagOf = (n: number) => log.decoded.find((d) => d.page === n)?.tag;
  return {
    arbiter, log, grants, acks, page, tagOf,
    advance: (ms: number) => { clock += ms; },
    setBuffered: (s: number) => { buffered = s; },
    /** The sink's own signal that everything written has played out. */
    sinkDrained: () => { pending = false; },
    settle: () => new Promise((r) => setTimeout(r, 0)),
  };
}

test("a second bot's reply waits for the first, then plays", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  r.arbiter.turnStart("B", "byte", "t2");
  r.arbiter.audio("B", "t2", r.page(2));
  await r.settle();
  assert.equal(r.arbiter.getState().speaking?.botId, "al");
  assert.deepEqual(r.arbiter.getState().queued.map((t) => t.botId), ["byte"]);
  assert.equal(r.tagOf(2), undefined, "the waiting turn's pages are held, not decoded");
  r.setBuffered(1);
  r.arbiter.done("A", "t1");
  r.arbiter.tick();
  assert.equal(r.arbiter.getState().speaking?.botId, "al", "still draining");
  r.setBuffered(0);
  r.arbiter.tick();
  await r.settle();
  assert.equal(r.arbiter.getState().speaking?.botId, "byte");
  assert.ok(r.tagOf(2)?.startsWith("B|t2#"));
});

test("PCM tagged for anything but the playing head is dropped", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  await r.settle();
  const tag = r.tagOf(1)!;
  r.arbiter.frame(tag, new Float32Array([0.5]));
  r.arbiter.frame(NULL_TAG, new Float32Array([0.9]));
  r.arbiter.frame("A|t1#999", new Float32Array([0.7]));
  assert.deepEqual(r.log.played, [0.5]);
});

test("a third live reply is stopped on the server and shown as skipped", () => {
  const r = rig();
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.turnStart("B", "byte", "t2");
  r.arbiter.turnStart("C", "caid", "t3");
  assert.deepEqual(r.log.stops, ["C:t3"]);
  assert.equal(r.arbiter.getState().skipped[0].reason, "queue_full");
});

test("a dropped turn's pages still go through its socket's decoder, so the next turn decodes", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  await r.settle();
  r.arbiter.turnStart("B", "byte", "t2");
  r.arbiter.audio("B", "t2", r.page(2));
  r.arbiter.clear();
  r.arbiter.audio("B", "t2", r.page(3));
  assert.equal(r.tagOf(2), NULL_TAG);
  assert.equal(r.tagOf(3), NULL_TAG);
  r.arbiter.done("B", "t2");
  r.arbiter.turnStart("B", "byte", "t4");
  r.arbiter.audio("B", "t4", r.page(4));
  r.arbiter.done("A", "t1");
  await r.settle();
  const order = r.log.decoded.filter((d) => d.socket === "B").map((d) => d.page);
  assert.deepEqual(order, [2, 3, 4], "socket B decoded in arrival order");
  assert.ok(r.tagOf(4)?.startsWith("B|t4#"));
});

test("skip on a reply still arriving stops it on the server; on a finished one it stays local", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "al", "t1");
  await r.settle();
  r.arbiter.skip();
  assert.deepEqual(r.log.stops, ["A:t1"]);
  r.arbiter.turnStart("A", "al", "t2");
  r.arbiter.done("A", "t2");
  r.setBuffered(3);
  await r.settle();
  r.arbiter.skip();
  assert.deepEqual(r.log.stops, ["A:t1"], "a fully received turn sends no stop");
});

test("clear stops every live turn and empties the queue", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.turnStart("B", "byte", "t2");
  await r.settle();
  r.arbiter.clear();
  assert.deepEqual(r.log.stops.sort(), ["A:t1", "B:t2"]);
  assert.equal(r.arbiter.getState().speaking, null);
  assert.equal(r.arbiter.getState().queued.length, 0);
});

test("a refused grant drops that turn silently and the next one gets its turn", async () => {
  const r = rig({ grant: "manual" });
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.turnStart("B", "byte", "t2");
  r.grants[0].resolve(null);
  await r.settle();
  assert.equal(r.arbiter.getState().skipped[0].reason, "refused");
  assert.equal(r.grants[1].turnId, "t2");
});

test("a grant that lands after Clear is released and never feeds audio", async () => {
  const r = rig({ grant: "manual" });
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  r.arbiter.clear();
  r.grants[0].resolve(42);
  await r.settle();
  assert.ok(r.log.released.includes(42));
  assert.equal(r.tagOf(1), NULL_TAG);
});

test("revocation stops the head, drops its late PCM and plays the next", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  r.arbiter.turnStart("B", "byte", "t2");
  await r.settle();
  const oldTag = r.tagOf(1)!;
  r.arbiter.revoked(1);
  await r.settle();
  r.arbiter.frame(oldTag, new Float32Array([0.3]));
  assert.deepEqual(r.log.played, []);
  assert.equal(r.arbiter.getState().speaking?.botId, "byte");
  assert.ok(r.log.flushes > 0);
});

test("read-aloud clears the queue and keeps auto replies out until it ends", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "al", "t1");
  await r.settle();
  assert.equal(await r.arbiter.manualStart(), true);
  assert.deepEqual(r.log.stops, ["A:t1"]);
  r.arbiter.turnStart("B", "byte", "t2");
  assert.equal(r.arbiter.getState().skipped[0].reason, "read_aloud");
  r.arbiter.manualEnd();
  r.arbiter.turnStart("B", "byte", "t3");
  await r.settle();
  assert.equal(r.arbiter.getState().speaking?.turnId, "t3");
});

test("read-aloud refused by the phone stays silent", async () => {
  const r = rig({ grant: false });
  assert.equal(await r.arbiter.manualStart(), false);
  assert.equal(r.arbiter.getState().manual, false);
});

test("during a call, other bots' replies are skipped; the call bot's still play", async () => {
  const r = rig();
  r.arbiter.setCall("al");
  r.arbiter.turnStart("B", "byte", "t1");
  assert.equal(r.arbiter.getState().skipped[0].reason, "in_call");
  r.arbiter.turnStart("A", "al", "t2");
  await r.settle();
  assert.equal(r.arbiter.getState().speaking?.botId, "al");
});

test("a reply that waits too long is dropped whole", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.turnStart("B", "byte", "t2");
  await r.settle();
  for (let i = 0; i < 7; i++) { r.advance(MAX_WAIT_MS / 6); r.arbiter.audio("B", "t2", r.page(10 + i)); }
  r.arbiter.tick();
  assert.equal(r.arbiter.getState().skipped[0].reason, "waited_too_long");
  assert.deepEqual(r.log.stops, ["B:t2"]);
});

test("muting a bot drops its turns", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.turnStart("B", "byte", "t2");
  await r.settle();
  r.arbiter.mute("byte");
  assert.equal(r.arbiter.getState().queued.length, 0);
  assert.equal(r.arbiter.getState().speaking?.botId, "al");
});

test("pages for a turn the queue doesn't track still reach the socket's decoder", () => {
  const r = rig();
  r.arbiter.audio("A", "gone", r.page(7));
  assert.equal(r.tagOf(7), NULL_TAG);
});

test("a fully received reply keeps the output until its decoder has handed over the last PCM", async () => {
  const r = rig({ ack: "manual" });
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  r.arbiter.done("A", "t1");
  r.arbiter.turnStart("B", "byte", "t2");
  await r.settle();
  r.arbiter.tick();
  assert.equal(r.arbiter.getState().speaking?.botId, "al", "PCM not back yet: still speaking on an empty sink");
  const tag = r.acks.shift()!;
  // One real decoder buffer: 960 samples at 24 kHz, 40 ms.
  r.arbiter.frame(tag, new Float32Array(960).fill(0.5));
  assert.deepEqual(r.log.played, [0.5], "late PCM still plays");
  r.arbiter.decoded(tag);
  await r.settle();
  r.advance(100);
  r.arbiter.tick();
  assert.equal(r.arbiter.getState().speaking?.botId, "al", "an empty buffer report is not a drain: the 40 ms frame may still be queued");
  r.sinkDrained();
  r.arbiter.tick();
  await r.settle();
  assert.equal(r.arbiter.getState().speaking?.botId, "byte");
});

test("a page-wide revocation voids a head still waiting on its grant", async () => {
  const r = rig({ grant: "manual" });
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  await r.settle();
  r.arbiter.revoked(null);
  assert.equal(r.arbiter.getState().skipped[0].reason, "elsewhere");
  r.grants[0].resolve(7);
  await r.settle();
  assert.ok(r.log.released.includes(7), "late grant is released");
  assert.deepEqual(r.log.played, []);
  assert.notEqual(r.tagOf(1)?.startsWith("A|t1#"), true, "never decoded under a playing tag");
});
