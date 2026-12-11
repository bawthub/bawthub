import assert from "node:assert/strict";
import test from "node:test";
import { remainingBufferedSeconds, resumeOutputNodes, suspendOutputNodes } from "./useRealtimeAudioOutput";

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

test("does not suspend a closed context", () => {
    const ctx = fakeContext("closed");
    suspendOutputNodes(asOutput(ctx, fakeSink()));
    assert.deepEqual(ctx.queue, []);
  });

// TASK-3003: the backlog counts down only while the context plays. The hook
// stores what is left when it suspends; reading the raw backlog from the last
// chunk after an idle suspend made a finished reply look like it was playing.
test("buffered audio counts down while playing and holds while suspended", () => {
  // 3 s queued when the last chunk arrived at t=1000 ms.
  assert.equal(remainingBufferedSeconds(3, 1000, 2000, true), 2);
  assert.equal(remainingBufferedSeconds(3, 1000, 5000, true), 0);
  // What suspend stores after the reply drained: 0, not the stale 3 s.
  const frozen = remainingBufferedSeconds(3, 1000, 5000, true);
  assert.equal(remainingBufferedSeconds(frozen, 5000, 9000, false), 0);
  // A context suspended mid-reply keeps what it had left.
  assert.equal(remainingBufferedSeconds(1.5, 2500, 9000, false), 1.5);
  assert.equal(remainingBufferedSeconds(0, 0, 9000, true), 0);
});
