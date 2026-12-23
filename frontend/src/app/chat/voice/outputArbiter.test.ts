import assert from "node:assert/strict";
import test from "node:test";
import { ARRIVAL_GAP_MS, DRAIN_GRACE_MS, GRANT_TIMEOUT_MS, NULL_TAG, OutputArbiter, type ArbiterDeps } from "./outputArbiter";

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

test("TASK-3855: replies in every split-screen pane are heard in order, none skipped", async () => {
  const r = rig();
  const panes = [["A", "al", "t1"], ["B", "byte", "t2"], ["C", "caid", "t3"], ["D", "dot", "t4"]] as const;
  panes.forEach(([socket, bot, turn], i) => { r.arbiter.turnStart(socket, bot, turn); r.arbiter.audio(socket, turn, r.page(i + 1)); });
  const heard: (string | undefined)[] = [];
  for (const [socket, , turn] of panes) {
    await r.settle();
    heard.push(r.arbiter.getState().speaking?.botId);
    r.arbiter.done(socket, turn);
  }
  assert.deepEqual(heard, ["al", "byte", "caid", "dot"]);
  assert.deepEqual(r.log.stops, []);
  assert.deepEqual(r.arbiter.getState().skipped, []);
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

test("TASK-3855: a reply waits out a ten-minute one and is then heard whole", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.turnStart("B", "byte", "t2");
  await r.settle();
  for (let i = 0; i < 60; i++) {
    r.advance(10_000);
    r.arbiter.audio("A", "t1", r.page(100 + i));
    r.arbiter.audio("B", "t2", r.page(1 + i));
    r.arbiter.tick();
  }
  r.arbiter.done("A", "t1");
  r.arbiter.done("B", "t2");
  await r.settle();
  assert.deepEqual(r.arbiter.getState().skipped, []);
  assert.deepEqual(r.log.stops, []);
  const played = r.log.decoded.filter((d) => d.tag.startsWith("B|t2#")).map((d) => d.page);
  assert.deepEqual(played, Array.from({ length: 60 }, (_, i) => i + 1));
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

test("TASK-3547: phaseOf says where a turn is, naming the bot ahead of a waiting one", async () => {
  const r = rig();
  assert.equal(r.arbiter.phaseOf("A", "t0"), "untracked");
  r.arbiter.turnStart("A", "caid", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  r.arbiter.turnStart("B", "snark", "t2");
  await r.settle();
  assert.equal(r.arbiter.phaseOf("A", "t1"), "playing");
  assert.equal(r.arbiter.phaseOf("B", "t2"), "waiting:caid");
  r.arbiter.mute("snark");
  assert.equal(r.arbiter.phaseOf("B", "t2"), "skipped:muted");
});

test("a reply still waiting on its first audio is not dropped as stalled (TASK-3547)", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  r.arbiter.turnStart("B", "snark", "t2");
  await r.settle();
  // The speech server is busy: no page for t2 for 30 s (al is still speaking).
  for (let i = 0; i < 3; i++) { r.advance(10_000); r.arbiter.audio("A", "t1", r.page(40 + i)); }
  r.arbiter.tick();
  assert.deepEqual(r.log.stops, [], "no stop sent for a turn with no audio yet");
  assert.deepEqual(r.arbiter.getState().skipped, []);
  r.arbiter.audio("B", "t2", r.page(2));
  assert.deepEqual(r.arbiter.getState().queued.map((t) => t.botId), ["snark"]);
  r.arbiter.done("A", "t1");
  r.arbiter.done("B", "t2");
  await r.settle();
  assert.equal(r.tagOf(2) !== undefined, true, "its audio plays once it arrives");
});

test("TASK-3788: a waiting reply whose bot goes quiet keeps its place and is heard", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  r.arbiter.turnStart("B", "snark", "t2");
  r.arbiter.audio("B", "t2", r.page(2));
  await r.settle();
  for (let i = 0; i < 3; i++) { r.advance(10_000); r.arbiter.audio("A", "t1", r.page(40 + i)); }
  r.arbiter.tick();
  assert.deepEqual(r.log.stops, []);
  r.arbiter.done("A", "t1");
  await r.settle();
  assert.equal(r.arbiter.getState().speaking?.botId, "snark");
  r.arbiter.tick();
  assert.equal(r.arbiter.getState().speaking?.botId, "snark", "its old arrival time doesn't cut it off as it starts");
  assert.ok(r.tagOf(2)?.startsWith("B|t2#"));
});

test("TASK-3561: a sink that never reports drained can't hold the queue forever", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "caid", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  await r.settle();
  r.arbiter.frame(r.tagOf(1)!, new Float32Array(48_000)); // 1 s of audio; sink never drains
  r.arbiter.turnStart("B", "nyx", "t2");
  r.arbiter.audio("B", "t2", r.page(2));
  r.arbiter.done("A", "t1");
  r.arbiter.tick();
  r.advance(DRAIN_GRACE_MS);
  r.arbiter.tick();
  assert.equal(r.arbiter.getState().speaking?.botId, "caid", "inside the clip length plus grace it still waits");
  r.advance(2_000);
  r.arbiter.tick();
  await r.settle();
  assert.equal(r.arbiter.getState().speaking?.botId, "nyx");
});

test("TASK-3561: a playing head with no audio and no end frees the output", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "caid", "t1");
  await r.settle();
  r.advance(ARRIVAL_GAP_MS - 1_000);
  r.arbiter.turnStart("B", "nyx", "t2");
  r.arbiter.audio("B", "t2", r.page(2));
  r.advance(2_000);
  r.arbiter.tick();
  await r.settle();
  assert.equal(r.arbiter.getState().speaking?.botId, "nyx");
  assert.deepEqual(r.log.stops, [], "TASK-3788: it can still speak later");
});

test("TASK-3561: a grant that never lands is given up", async () => {
  const r = rig({ grant: "manual" });
  r.arbiter.turnStart("A", "caid", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  r.arbiter.turnStart("B", "nyx", "t2");
  r.advance(GRANT_TIMEOUT_MS + 1);
  r.arbiter.tick();
  assert.equal(r.grants.length, 2, "the next turn asked for the output");
  assert.equal(r.grants[1].turnId, "t2");
});

test("a reply that already played never plays again when its turn_start comes back", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  r.arbiter.done("A", "t1");
  await r.settle();
  r.arbiter.frame(r.tagOf(1)!, new Float32Array([1]));
  r.sinkDrained();
  r.arbiter.tick();
  assert.equal(r.arbiter.getState().speaking, null);
  // The socket redials and the server resends the same turn.
  r.arbiter.socketGone("A");
  r.arbiter.bindSocket("A", "al");
  r.arbiter.turnStart("A", "al", "t1");
  r.arbiter.audio("A", "t1", r.page(9));
  await r.settle();
  assert.equal(r.arbiter.getState().speaking, null, "nothing replays");
  assert.notEqual(r.tagOf(9), r.tagOf(1));
  assert.ok(r.log.stops.includes("A:t1"), "the server is told to stop resending it");
  assert.equal(r.arbiter.phaseOf("A", "t1"), "skipped:already_played");
});

test("TASK-3561: a pane switched to another bot drops the old bot's clips and ignores its late frames", async () => {
  const r = rig();
  r.arbiter.bindSocket("A", "snark");
  r.arbiter.bindSocket("B", "caid");
  r.arbiter.turnStart("A", "snark", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  r.arbiter.turnStart("B", "caid", "t2");
  r.arbiter.audio("B", "t2", r.page(2));
  await r.settle();
  assert.deepEqual(r.arbiter.getState().queued.map((t) => t.botId), ["caid"]);
  // Pane B switches from caid to rook.
  r.arbiter.bindSocket("B", "rook");
  assert.deepEqual(r.arbiter.getState().queued, []);
  // A late caid frame on the same pane never queues.
  r.arbiter.turnStart("B", "caid", "t3");
  assert.equal(r.arbiter.phaseOf("B", "t3"), "untracked");
  r.arbiter.turnStart("B", "rook", "t4");
  assert.deepEqual(r.arbiter.getState().queued.map((t) => t.botId), ["rook"]);
});

test("TASK-3561: a closed socket takes no new turns until it binds again", () => {
  const r = rig();
  r.arbiter.bindSocket("A", "caid");
  r.arbiter.socketGone("A");
  r.arbiter.turnStart("A", "caid", "t1");
  assert.equal(r.arbiter.phaseOf("A", "t1"), "untracked");
});

test("TASK-3562: replies the server holds behind the playing one show as waiting, in order", async () => {
  const r = rig();
  r.arbiter.bindSocket("A", "snark");
  r.arbiter.turnStart("A", "snark", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  r.arbiter.turnPending("A", "snark", "t2");
  r.arbiter.turnPending("A", "snark", "t3");
  r.arbiter.turnPending("A", "other", "t9"); // off-screen bot never queues
  await r.settle();
  assert.deepEqual(r.arbiter.getState().queued.map((t) => t.turnId), ["t2", "t3"]);
  assert.equal(r.arbiter.detail("A|t2")?.hasAudio, false);
  // t2 starts for real: it leaves the pending list and becomes a normal turn.
  r.arbiter.done("A", "t1");
  r.arbiter.turnStart("A", "snark", "t2");
  assert.equal(r.arbiter.getState().speaking?.turnId, "t2");
  assert.deepEqual(r.arbiter.getState().queued.map((t) => t.turnId), ["t3"]);
  // The server gave t3 to another page.
  r.arbiter.turnPendingEnd("A", "t3");
  assert.deepEqual(r.arbiter.getState().queued, []);
});

test("TASK-3562: a held reply skipped from the queue is dropped when it starts", () => {
  const r = rig();
  r.arbiter.bindSocket("A", "snark");
  r.arbiter.turnStart("A", "snark", "t1");
  r.arbiter.turnPending("A", "snark", "t2");
  r.arbiter.turnPending("A", "snark", "t3");
  r.arbiter.skipTurn("A|t2");
  assert.deepEqual(r.arbiter.getState().queued.map((t) => t.turnId), ["t3"]);
  assert.equal(r.arbiter.getState().skipped[0].turnId, "t2");
  r.arbiter.turnStart("A", "snark", "t2");
  assert.ok(r.log.stops.includes("A:t2"), "the server is told to stop it");
  assert.deepEqual(r.arbiter.getState().queued.map((t) => t.turnId), ["t3"]);
  r.arbiter.clear();
  assert.deepEqual(r.arbiter.getState().queued, []);
  r.arbiter.socketGone("A");
});

/** Run the 200 ms speaking tick for [ms], as the page does. */
function quiet(r: ReturnType<typeof rig>, ms: number) {
  for (let t = 0; t < ms; t += 200) { r.advance(200); r.arbiter.tick(); }
}

test("TASK-3788: a reply that talks, works 30 s and then 200 s, and talks again is heard in full", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "nyx", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  await r.settle();
  for (const [ms, n] of [[30_000, 2], [200_000, 3]]) {
    quiet(r, ms);
    assert.equal(r.arbiter.getState().speaking, null, "the output is free while it works");
    r.arbiter.audio("A", "t1", r.page(n));
    r.arbiter.tick();
    await r.settle();
    assert.equal(r.arbiter.getState().speaking?.botId, "nyx");
    assert.ok(r.tagOf(n)?.startsWith("A|t1#"), `page ${n} plays`);
    r.arbiter.frame(r.tagOf(n)!, new Float32Array([n]));
    r.sinkDrained();
  }
  assert.deepEqual(r.log.played, [2, 3]);
  assert.deepEqual(r.log.stops, []);
  assert.deepEqual(r.arbiter.getState().skipped, []);
  r.arbiter.done("A", "t1");
  assert.equal(r.arbiter.getState().speaking, null);
});

test("TASK-3788: another bot speaks in the quiet stretch, then the first takes its voice back", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "nyx", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  await r.settle();
  r.arbiter.turnStart("B", "caid", "t2");
  r.arbiter.audio("B", "t2", r.page(2));
  quiet(r, ARRIVAL_GAP_MS + 400);
  await r.settle();
  assert.equal(r.arbiter.getState().speaking?.botId, "caid");
  r.arbiter.audio("A", "t1", r.page(3));
  await r.settle();
  assert.equal(r.arbiter.getState().speaking?.botId, "caid", "it waits its turn, no talking over");
  assert.equal(r.tagOf(3), undefined);
  r.arbiter.done("B", "t2");
  await r.settle();
  assert.equal(r.arbiter.getState().speaking?.botId, "nyx");
  assert.ok(r.tagOf(3)?.startsWith("A|t1#"));
});

test("TASK-3788: Stop during the quiet stretch silences the rest of the reply", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "nyx", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  await r.settle();
  quiet(r, 30_000);
  r.arbiter.mute("nyx", "skipped");
  assert.deepEqual(r.log.stops, ["A:t1"]);
  r.arbiter.audio("A", "t1", r.page(2));
  await r.settle();
  assert.equal(r.tagOf(2), NULL_TAG);
  assert.equal(r.arbiter.getState().speaking, null);
});

test("TASK-3788: a quiet reply that ends, or is replaced by its bot's next turn, leaves cleanly", async () => {
  const r = rig();
  r.arbiter.turnStart("A", "nyx", "t1");
  r.arbiter.audio("A", "t1", r.page(1));
  await r.settle();
  quiet(r, 30_000);
  r.arbiter.turnStart("A", "nyx", "t2");
  r.arbiter.audio("A", "t2", r.page(2));
  await r.settle();
  assert.equal(r.arbiter.phaseOf("A", "t1"), "untracked");
  assert.equal(r.arbiter.getState().speaking?.turnId, "t2");
  assert.ok(r.tagOf(2)?.startsWith("A|t2#"));
});
