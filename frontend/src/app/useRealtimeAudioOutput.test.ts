import assert from "node:assert/strict";
import test from "node:test";
import { disposeOutput, isSoundBlocked, onSoundBlockedChange, QueuedSound, resumeOutputNodes, settleWithin, suspendOutputNodes } from "./useRealtimeAudioOutput";
import { shippedPlayer } from "./shippedPlayerRig";

// Mimics Chromium: resume()/suspend() resolve later, and `state` only flips
// when they settle, applied in call order.
function fakeContext(initial: AudioContextState) {
  const ctx = {
    state: initial,
    queue: [] as AudioContextState[],
    resume() { ctx.queue.push("running"); return Promise.resolve(); },
    suspend() { ctx.queue.push("suspended"); return Promise.resolve(); },
    settle() { for (const s of ctx.queue.splice(0)) ctx.state = s; },
  };
  return ctx;
}

function fakeSink() {
  const el = { paused: false, pause() { el.paused = true; }, play() { el.paused = false; return Promise.resolve(); } };
  return el;
}

const asOutput = (ctx: ReturnType<typeof fakeContext>, sink: ReturnType<typeof fakeSink>) =>
  ({ audioContext: ctx, sinkEl: sink }) as unknown as Parameters<typeof suspendOutputNodes>[0];

test("a hold right after resume() still ends suspended", () => {
    const ctx = fakeContext("suspended");
    const sink = fakeSink();
    const out = asOutput(ctx, sink);
    resumeOutputNodes(out);
    assert.equal(ctx.state, "suspended"); // resume still pending
    suspendOutputNodes(out);
    ctx.settle();
    assert.equal(ctx.state, "suspended");
    assert.equal(sink.paused, true);
  });

// TASK-4248: on iPhone another app's music leaves the page's sound "interrupted".
test("a reply resumes sound that another app interrupted", () => {
  const ctx = fakeContext("interrupted" as AudioContextState);
  resumeOutputNodes(asOutput(ctx, fakeSink()));
  ctx.settle();
  assert.equal(ctx.state, "running");
});

test("the iPhone app's player pauses and goes on with the page", () => {
  const holds: boolean[] = [];
  const out = { audioContext: fakeContext("running"), sinkEl: null, native: { hold: (on: boolean) => holds.push(on) } } as unknown as Parameters<typeof suspendOutputNodes>[0];
  suspendOutputNodes(out);
  resumeOutputNodes(out);
  assert.deepEqual(holds, [true, false]);
});

test("does not suspend a closed context", () => {
    const ctx = fakeContext("closed");
    suspendOutputNodes(asOutput(ctx, fakeSink()));
    assert.deepEqual(ctx.queue, []);
  });

// TASK-4196: what has been heard is what was sent less what is queued. The
// queue used to be known only once the player answered, so each frame that
// arrived put it ahead and back, and the last word lit again for a moment.
test("what has been heard only moves on, through frames arriving, a wait to start and a tool pause", () => {
  const queued = new QueuedSound();
  const worklet = shippedPlayer((m) => { if (typeof m.playedSamples === "number") answers.push(m.playedSamples); });
  const answers: number[] = [];
  let sent = 0, last = 0;
  const heard = () => {
    const now = sent - queued.samples();
    assert.ok(now >= last, `went back from ${last} to ${now}`);
    return (last = now);
  };
  const send = (samples: number) => {
    sent += samples;
    queued.wrote(samples);
    worklet.port.onmessage({ data: { type: "audio", frame: new Float32Array(samples).fill(0.5), micDuration: 0 } });
  };
  // The page hears of what played only a few quanta later.
  const play = (quanta: number) => {
    for (let i = 0; i < quanta; i++) {
      worklet.process([], [[new Float32Array(128)]]);
      if (i % 5 === 4) for (const a of answers.splice(0)) queued.report(a);
      heard();
    }
  };
  send(3840);
  play(20);
  assert.equal(heard(), 0, "nothing is heard while the player waits to start");
  for (let i = 0; i < 20; i++) { send(3840); play(10); }
  play(1000);
  assert.equal(heard(), sent, "all of it was heard");
  // The bot worked for a while, and speaks again.
  const before = sent;
  for (let i = 0; i < 4; i++) { send(3840); assert.equal(heard(), before); }
  play(1000);
  assert.equal(heard(), sent);
});

test("a reply cut off leaves nothing queued, even when an older count comes in after it", () => {
  const queued = new QueuedSound();
  queued.wrote(48_000);
  queued.report(9_600);
  queued.clear();
  queued.report(12_000);
  assert.equal(queued.samples(), 0);
  queued.wrote(4_800);
  assert.equal(queued.samples(), 4_800);
});

// TASK-3020: an untouched page refuses the sink's play(). Record the block so
// the chat can offer "Play", and hold the reply (context suspended) until then.
test("an autoplay refusal marks sound blocked and holds the reply until a play succeeds", async () => {
  const ctx = fakeContext("running");
  const sink = fakeSink();
  sink.paused = true;
  let allowed = false;
  sink.play = () => {
    if (!allowed) return Promise.reject(Object.assign(new Error("no gesture"), { name: "NotAllowedError" }));
    sink.paused = false;
    return Promise.resolve();
  };
  const seen: boolean[] = [];
  const off = onSoundBlockedChange((b) => seen.push(b));
  resumeOutputNodes(asOutput(ctx, sink));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(isSoundBlocked(), true);
  ctx.settle();
  assert.equal(ctx.state, "suspended", "the reply waits in the suspended output");

  allowed = true; // the user tapped Play
  resumeOutputNodes(asOutput(ctx, sink));
  await new Promise((r) => setTimeout(r, 0));
  ctx.settle();
  assert.equal(isSoundBlocked(), false);
  assert.equal(ctx.state, "running");
  assert.deepEqual(seen, [true, false]);
  off();
});

// TASK-3217: Chromium leaves a blocked resume() pending until a gesture, and
// setup awaiting it hung the whole spoken-reply output until a reload.
test("setup stops waiting on a resume() the browser never settles", async () => {
  const started = Date.now();
  await settleWithin(new Promise(() => {}), 20);
  assert.ok(Date.now() - started < 1000);
  await settleWithin(Promise.reject(new Error("refused")), 1000); // a rejection also ends the wait
  await settleWithin(Promise.resolve(), 1000);
});

test("a sink failure other than an autoplay refusal does not ask for a tap", async () => {
  const ctx = fakeContext("running");
  const sink = fakeSink();
  sink.paused = true;
  sink.play = () => Promise.reject(Object.assign(new Error("gone"), { name: "AbortError" }));
  resumeOutputNodes(asOutput(ctx, sink));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(isSoundBlocked(), false);
  assert.deepEqual(ctx.queue, []);
});

// TASK-3468: the idle suspend between turns is ours, not the browser refusing
// audio. A resume followed by that suspend must not raise the Play prompt.
test("our own idle suspend after a resume is not read as an autoplay block", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userActivation: { hasBeenActive: false } } });
  try {
    const ctx = fakeContext("suspended");
    const out = { audioContext: ctx, sinkEl: null } as unknown as Parameters<typeof suspendOutputNodes>[0];
    resumeOutputNodes(out);
    suspendOutputNodes(out);
    ctx.settle();
    t.mock.timers.tick(600);
    assert.equal(isSoundBlocked(), false);

    // A resume the browser really leaves pending is still reported.
    resumeOutputNodes({ audioContext: { ...ctx, state: "suspended", resume: () => new Promise(() => {}) }, sinkEl: null } as unknown as Parameters<typeof suspendOutputNodes>[0]);
    t.mock.timers.tick(600);
    assert.equal(isSoundBlocked(), true);
  } finally {
    if (nav) Object.defineProperty(globalThis, "navigator", nav);
    else delete (globalThis as { navigator?: unknown }).navigator;
  }
});

test("a setup that failed part way closes what it had opened", () => {
  let closed = 0;
  const audioContext = { state: "running", close: async () => { closed++; } } as unknown as AudioContext;
  disposeOutput({ audioContext });
  assert.equal(closed, 1, "no sink, worklet or decoder yet");
  let ended = 0;
  disposeOutput({ audioContext, decoder: { terminate: () => { ended++; } } as unknown as Worker });
  assert.deepEqual([closed, ended], [2, 1]);
  disposeOutput({ audioContext: { state: "closed", close: () => { throw new Error("closed twice"); } } as unknown as AudioContext });
});
