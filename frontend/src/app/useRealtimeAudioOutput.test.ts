import assert from "node:assert/strict";
import test from "node:test";
import { resumeOutputNodes, suspendOutputNodes } from "./useRealtimeAudioOutput";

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
