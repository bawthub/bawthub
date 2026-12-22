import assert from "node:assert/strict";
import { before, mock, test } from "node:test";

type Config = {
  bufferLength: number;
  encoderSampleRate: number;
};
const options: Config[] = [];
class Recorder {
  constructor(config: Config) {
    options.push(config);
  }
}
mock.module("opus-recorder", { defaultExport: Recorder });
let createMicOpusRecorder: typeof import("./micOpusRecorder").createMicOpusRecorder;
let openMicStream: typeof import("./micOpusRecorder").openMicStream;
before(async () => { ({ createMicOpusRecorder, openMicStream } = await import("./micOpusRecorder")); });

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

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143 Safari/537.36";
const ANDROID = "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/143 Mobile Safari/537.36";
const FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0";

/** A browser whose own ranking wins unless a device it lists is asked for exactly. */
function browser(userAgent: string, listed = ["communications", "default"], refusal = "OverconstrainedError") {
  const asked: MediaTrackConstraints[] = [];
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
    userAgent,
    mediaDevices: { getUserMedia: async ({ audio }: { audio: MediaTrackConstraints }) => {
      asked.push(audio);
      const { exact } = audio.deviceId as { exact?: string };
      if (exact && !listed.includes(exact)) throw new DOMException("no", refusal);
      return { label: exact ?? "browser's favourite" };
    } },
  } });
  return asked;
}

test("desktop Chromium is asked for the system's communications mic exactly", async () => {
  const asked = browser(WINDOWS);
  assert.deepEqual(await openMicStream(), { label: "communications" });
  assert.equal(asked.length, 1);
  const { deviceId, ...rest } = asked[0];
  assert.deepEqual(deviceId, { exact: "communications" });
  assert.deepEqual(rest, { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 });
});

test("a system with no communications device uses its default mic", async () => {
  browser(WINDOWS, ["default"]);
  assert.deepEqual(await openMicStream(), { label: "default" });
});

test("with no system device named, the mic still opens", async () => {
  const asked = browser(WINDOWS, []);
  await openMicStream();
  assert.deepEqual(asked.map((a) => a.deviceId), [{ exact: "communications" }, { exact: "default" }, { ideal: "default" }]);
});

test("a refused permission is not asked for twice", async () => {
  const asked = browser(WINDOWS, [], "NotAllowedError");
  await assert.rejects(openMicStream(), { name: "NotAllowedError" });
  assert.equal(asked.length, 1);
});

test("phones and other browsers keep the default as a hint", async () => {
  for (const ua of [ANDROID, FIREFOX]) {
    const asked = browser(ua);
    await openMicStream();
    assert.deepEqual(asked.map((a) => a.deviceId), [{ ideal: "default" }], ua);
  }
});

test("a chosen input is asked for exactly", async () => {
  const asked = browser(ANDROID, ["bt7"]);
  await openMicStream("bt7");
  assert.deepEqual(asked.map((a) => a.deviceId), [{ exact: "bt7" }]);
});

test("a picked mic is asked for first, and a missing one falls back to the system's", async () => {
  const { useAudioDeviceChoice } = await import("./audioDevices");
  useAudioDeviceChoice.setState({ mic: { id: "desk", label: "Desk mic" } });
  try {
    browser(WINDOWS, ["desk", "communications"]);
    assert.deepEqual(await openMicStream(), { label: "desk" });
    browser(WINDOWS);
    assert.deepEqual(await openMicStream(), { label: "communications" });
  } finally { useAudioDeviceChoice.setState({ mic: null }); }
});

test("a recorder with no source of its own opens the same mic", async () => {
  const asked = browser(WINDOWS);
  const recorder = createMicOpusRecorder(48000, true);
  recorder.audioContext = { createMediaStreamSource: (stream: unknown) => ({ stream }) } as unknown as AudioContext;
  await recorder.initSourceNode();
  assert.deepEqual(asked.map((a) => a.deviceId), [{ exact: "communications" }]);
  assert.deepEqual(recorder.sourceNode, { stream: recorder.stream });
});
