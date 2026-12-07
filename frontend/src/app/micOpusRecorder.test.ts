import assert from "node:assert/strict";
import { before, mock, test } from "node:test";

type Config = {
  bufferLength: number;
  encoderSampleRate: number;
  mediaTrackConstraints: Record<string, unknown>;
};
const options: Config[] = [];
class Recorder {
  constructor(config: Config) {
    options.push(config);
  }
}
mock.module("opus-recorder", { defaultExport: Recorder });
let createMicOpusRecorder: typeof import("./micOpusRecorder").createMicOpusRecorder;
before(async () => { ({ createMicOpusRecorder } = await import("./micOpusRecorder")); });

test("mic buffers are supported ScriptProcessor sizes at browser sample rates", () => {
  for (const sampleRate of [8000, 16000, 22050, 24000, 44100, 48000, 96000, 192000, 384000]) {
    for (const mobile of [false, true]) {
      createMicOpusRecorder(sampleRate, mobile);
      const { bufferLength, encoderSampleRate } = options.at(-1)!;
      assert.ok(bufferLength >= 256 && bufferLength <= 16384, `${sampleRate}/${mobile}`);
      assert.equal(bufferLength & (bufferLength - 1), 0, `${sampleRate}/${mobile}`);
      assert.equal(encoderSampleRate, 24000);
    }
  }
});

test("44.1 and 48 kHz keep desktop and mobile buffers near their target durations", () => {
  for (const sampleRate of [44100, 48000]) {
    createMicOpusRecorder(sampleRate, false);
    assert.equal(options.at(-1)!.bufferLength, 2048);
    createMicOpusRecorder(sampleRate, true);
    assert.equal(options.at(-1)!.bufferLength, 4096);
  }
});

test("mic constraints are audio track constraints, not a nested getUserMedia request", () => {
  // opus-recorder calls getUserMedia({ audio: mediaTrackConstraints }).
  createMicOpusRecorder(48000, true);
  const c = options.at(-1)!.mediaTrackConstraints;
  assert.equal(c.audio, undefined);
  assert.equal(c.video, undefined);
  assert.equal(c.echoCancellation, true);
  assert.equal(c.noiseSuppression, true);
  assert.equal(c.autoGainControl, true);
  assert.equal(c.channelCount, 1);
});
