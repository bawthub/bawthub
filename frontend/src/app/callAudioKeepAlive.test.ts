import assert from "node:assert/strict";
import { test } from "node:test";
import { keepCallAudioRunning, micSnapshot } from "./callAudioKeepAlive";

class FakeContext extends EventTarget {
  state = "running";
  resumed = 0;
  sampleRate = 48000;
  async resume() { this.resumed++; this.state = "running"; }
}

test("a suspended or interrupted call context is resumed until stopped", () => {
  const playback = new FakeContext();
  const recorder = new FakeContext();
  const stop = keepCallAudioRunning([playback as unknown as AudioContext, recorder as unknown as AudioContext, null]);
  recorder.state = "suspended";
  recorder.dispatchEvent(new Event("statechange"));
  playback.state = "interrupted";
  playback.dispatchEvent(new Event("statechange"));
  assert.equal(recorder.resumed, 1);
  assert.equal(playback.resumed, 1);
  stop();
  recorder.state = "suspended";
  recorder.dispatchEvent(new Event("statechange"));
  assert.equal(recorder.resumed, 1);
});

test("a running context is left alone", () => {
  const ctx = new FakeContext();
  const stop = keepCallAudioRunning([ctx as unknown as AudioContext]);
  ctx.dispatchEvent(new Event("statechange"));
  assert.equal(ctx.resumed, 0);
  stop();
});

test("mic snapshot reports the recorder context and track", () => {
  const track = { label: "Headset", readyState: "live", muted: true, enabled: true, getSettings: () => ({ sampleRate: 16000, echoCancellation: true, deviceId: "abcdef0123456789" }) };
  const snap = micSnapshot({
    audioContext: { state: "suspended", sampleRate: 48000 } as unknown as AudioContext,
    stream: { getAudioTracks: () => [track] } as unknown as MediaStream,
    encodedSamplePosition: 96000,
  });
  assert.deepEqual(snap, {
    ctxState: "suspended", ctxRate: 48000, encodedSeconds: 2,
    track: { label: "Headset", readyState: "live", muted: true, enabled: true, rate: 16000, echoCancellation: true, deviceId: "abcdef01" },
  });
  assert.equal(micSnapshot(null), null);
});
