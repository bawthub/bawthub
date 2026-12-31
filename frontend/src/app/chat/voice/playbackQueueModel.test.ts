import assert from "node:assert/strict";
import test from "node:test";
import { createSpeechTurn } from "../../callWindows/speechTurn";
import { OutputArbiter } from "./outputArbiter";
import type { ArbiterDeps } from "./outputArbiterTypes";
import { STUCK_WAIT_MS, queueView } from "./playbackQueueModel";

function rig() {
  let clock = 0;
  let token = 1;
  const stops: string[] = [];
  const deps: ArbiterDeps = {
    acquire: () => Promise.resolve(token++),
    release: () => {},
    turn: createSpeechTurn().gate,
    sendStop: (socket, turnId) => stops.push(`${socket}:${turnId}`),
    decode: (_socket, tag) => queueMicrotask(() => arbiter.decoded(tag)),
    flushOutput: () => {},
    suspendOutput: () => {},
    play: () => {},
    sinkIdle: () => true,
    now: () => clock,
  };
  const arbiter = new OutputArbiter(deps);
  const view = () => queueView(arbiter.getState(), (k) => arbiter.detail(k), arbiter.now());
  return { arbiter, stops, view, advance: (ms: number) => { clock += ms; }, settle: () => new Promise((r) => setTimeout(r, 0)) };
}

test("queue view: playing then waiting in order, and nothing when idle", async () => {
  const r = rig();
  assert.equal(r.view().active, false);
  r.arbiter.turnStart("s1", "vex", "t1");
  r.arbiter.turnStart("s2", "nova", "t2");
  await r.settle();
  const v = r.view();
  assert.equal(v.playing?.botId, "vex");
  assert.deepEqual(v.waiting.map((w) => w.botId), ["nova"]);
  assert.equal(v.stuck, false);
});

test("a quiet head still generating is not stuck, nor is a long wait behind it", async () => {
  const r = rig();
  r.arbiter.turnStart("s1", "vex", "t1");
  r.arbiter.turnStart("s2", "nova", "t2");
  await r.settle();
  r.arbiter.audio("s1", "t1", new Uint8Array([1]));
  // The bot spoke, then runs a tool: quiet for 15 s mid-turn.
  r.advance(15_000);
  assert.equal(r.view().playing?.stuck, null);
  assert.equal(r.view().stuck, false);
  r.arbiter.audio("s1", "t1", new Uint8Array([2]));
  r.advance(STUCK_WAIT_MS - 14_000);
  assert.equal(r.view().playing?.botId, "vex");
  assert.equal(r.view().waiting[0].stuck, null);
  assert.equal(r.view().stuck, false);
});

test("a long wait with nothing playing ahead is stuck", () => {
  const r = rig();
  r.arbiter.turnPending("s1", "vex", "t1");
  r.advance(STUCK_WAIT_MS + 1_000);
  assert.match(r.view().waiting[0].stuck ?? "", /waiting 61 s/);
  assert.equal(r.view().stuck, true);
});

test("a waiting reply whose voice is down says so at once; one with another voice doesn't", () => {
  const r = rig();
  r.arbiter.turnPending("s1", "vex", "t1");
  r.arbiter.turnPending("s2", "nova", "t2");
  const v = queueView(r.arbiter.getState(), (k) => r.arbiter.detail(k), r.arbiter.now(), (botId) => botId === "vex");
  assert.deepEqual(v.waiting.map((w) => [w.botId, w.stuck]), [["vex", "voice is down"], ["nova", null]]);
  assert.equal(v.stuck, true);
});

test("skipTurn drops a waiting reply without touching the one playing", async () => {
  const r = rig();
  r.arbiter.turnStart("s1", "vex", "t1");
  r.arbiter.turnStart("s2", "nova", "t2");
  await r.settle();
  r.arbiter.skipTurn("s2|t2");
  const v = r.view();
  assert.equal(v.playing?.botId, "vex");
  assert.deepEqual(v.waiting, []);
  assert.deepEqual(r.stops, ["s2:t2"]);
  assert.equal(r.arbiter.getState().skipped[0].reason, "skipped");
});
