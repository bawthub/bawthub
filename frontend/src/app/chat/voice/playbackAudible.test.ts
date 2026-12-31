import assert from "node:assert/strict";
import test from "node:test";
import { PLAYBACK_CHECK_MS, PlaybackCheck, playbackState, type PlaybackSnapshot } from "./playbackAudible";

const ok: PlaybackSnapshot = {
  suppressed: false, pending: false,
  contextState: "running", visibility: "visible", held: false,
};

test("TASK-3402: every reply gets a state, audible or not", () => {
  assert.equal(playbackState(ok), "playing");
  assert.equal(playbackState({ ...ok, contextState: "suspended" }), "blocked");
  assert.equal(playbackState({ ...ok, contextState: "suspended", held: true }), "playing", "replay or pause holds the output");
  assert.equal(playbackState({ ...ok, visibility: "hidden" }), "hidden");
  assert.equal(playbackState({ ...ok, pending: true, contextState: "suspended" }), "pending");
  assert.equal(playbackState({ ...ok, suppressed: true, pending: true }), "suppressed");
  assert.equal(playbackState({ ...ok, suppressed: true, claimedElsewhere: true }), "claimed-elsewhere");
});

test("TASK-3402: one report per reply from a timer at turn start, with frame counts", () => {
  const sent: string[] = [];
  const ws = { readyState: 1, send: (s: string) => sent.push(s) } as unknown as WebSocket;
  (globalThis as { WebSocket?: unknown }).WebSocket ??= { OPEN: 1 };
  let fire: (() => void) | null = null;
  let delay = 0;
  const check = new PlaybackCheck({ set: (fn, ms) => { fire = fn; delay = ms; return 1; }, clear: () => { fire = null; } });
  let snap = ok;
  assert.equal(check.start("t1", false, () => snap, () => ws), false);
  check.start("t2", false, () => snap, () => ws); // a new reply replaces the old check
  assert.equal(delay, PLAYBACK_CHECK_MS);
  fire!();
  assert.deepEqual(sent, [], "no audio yet: checked again later");
  check.received = 3;
  snap = { ...ok, pending: true };
  fire!();
  assert.deepEqual(sent.map((s) => JSON.parse(s)), [
    { type: "playback", state: "pending", turn_id: "t2", frames_received: 3, frames_played: 0 },
  ]);
});

test("TASK-3402: a reply that never gets audio reports no-audio", () => {
  const sent: string[] = [];
  const ws = { readyState: 1, send: (s: string) => sent.push(s) } as unknown as WebSocket;
  let fire: (() => void) | null = null;
  const check = new PlaybackCheck({ set: (fn) => { fire = fn; return 1; }, clear: () => { fire = null; } });
  check.start("t3", false, () => ok, () => ws);
  for (let i = 0; i < 40 && sent.length === 0; i++) fire!();
  assert.equal(JSON.parse(sent[0]!).state, "no-audio");
});

test("TASK-3468: a long silent turn with an idle-suspended output is no-audio, not blocked", () => {
  const sent: string[] = [];
  const ws = { readyState: 1, send: (s: string) => sent.push(s) } as unknown as WebSocket;
  let fire: (() => void) | null = null;
  const check = new PlaybackCheck({ set: (fn) => { fire = fn; return 1; }, clear: () => { fire = null; } });
  check.start("t4", false, () => ({ ...ok, contextState: "suspended" }), () => ws);
  for (let i = 0; i < 40 && sent.length === 0; i++) fire!();
  assert.equal(JSON.parse(sent[0]!).state, "no-audio");
});

test("TASK-3547: a turn the output queue holds or skipped is not reported as playing", () => {
  assert.equal(playbackState({ ...ok, queue: "playing" }), "playing");
  assert.equal(playbackState({ ...ok, queue: "waiting:caid" }), "queued");
  assert.equal(playbackState({ ...ok, queue: "granting" }), "queued");
  assert.equal(playbackState({ ...ok, queue: "skipped:stalled" }), "skipped");
  assert.equal(playbackState({ ...ok, queue: "untracked" }), "playing", "no queue entry: judged on the output alone");
});

test("TASK-5068: frames that arrive but never reach the speaker are silent, not playing", () => {
  const stateFor = (received: number, snap: Partial<PlaybackSnapshot>) => {
    const sent: string[] = [];
    const ws = { readyState: 1, send: (s: string) => sent.push(s) } as unknown as WebSocket;
    let fire: (() => void) | null = null;
    const check = new PlaybackCheck({ set: (fn) => { fire = fn; return 1; }, clear: () => { fire = null; } });
    check.start("t6", false, () => ({ ...ok, queue: "playing", ...snap }), () => ws);
    check.received = received;
    fire!();
    return JSON.parse(sent[0]!).state;
  };
  assert.equal(stateFor(27, { written: 0 }), "silent");
  assert.equal(stateFor(27, { written: 47 }), "playing");
  assert.equal(stateFor(1, { written: 0 }), "playing", "the first frame may still be decoding");
  assert.equal(stateFor(27, { written: 0, held: true }), "playing", "held on purpose");
});

test("TASK-3547: the report carries the queue phase and frames written to the speaker", () => {
  const sent: string[] = [];
  const ws = { readyState: 1, send: (s: string) => sent.push(s) } as unknown as WebSocket;
  let fire: (() => void) | null = null;
  const check = new PlaybackCheck({ set: (fn) => { fire = fn; return 1; }, clear: () => { fire = null; } });
  check.start("t5", false, () => ({ ...ok, queue: "waiting:caid", written: 0 }), () => ws);
  check.received = 23;
  check.played = 23;
  fire!();
  assert.deepEqual(JSON.parse(sent[0]!), {
    type: "playback", state: "queued", turn_id: "t5", frames_received: 23, frames_played: 23, queue: "waiting:caid", frames_written: 0,
  });
});
