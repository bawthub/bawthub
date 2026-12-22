import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { useAudioDeviceChoice } from "./audioDevices";
import { openCallMic } from "./callMic";

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143 Safari/537.36";
const settle = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };

class Track extends EventTarget {
  stopped = false;
  constructor(readonly id: string, readonly label = id) { super(); }
  stop() { this.stopped = true; }
  getSettings() { return { deviceId: this.id }; }
}

const system = "communications";
let connected: string[];
let opened: Track[];
let media: EventTarget;
beforeEach(() => {
  connected = [system, "desk", "buds"];
  opened = [];
  media = Object.assign(new EventTarget(), {
    enumerateDevices: async () => connected.map((deviceId) => ({ kind: "audioinput", deviceId, label: deviceId })),
    getUserMedia: async ({ audio }: { audio: { deviceId: { exact?: string } } }) => {
      const id = audio.deviceId.exact ?? "hint";
      if (id !== "hint" && !connected.includes(id)) throw new DOMException("gone", "OverconstrainedError");
      const track = new Track(id);
      opened.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    },
  });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: WINDOWS, mediaDevices: media } });
  useAudioDeviceChoice.setState({ mic: null, speaker: null });
});

const heard = () => opened.filter((t) => !t.stopped).map((t) => t.id);
const pick = (id: string | null) => useAudioDeviceChoice.getState().setMic(id ? { id, label: id } : null);
function openMic() {
  const live = new Set<string>();
  const context = {
    createGain: () => ({}),
    createMediaStreamSource: (s: MediaStream) => {
      const id = s.getAudioTracks()[0].label;
      return { connect: () => live.add(id), disconnect: () => live.delete(id) };
    },
  } as unknown as AudioContext;
  return openCallMic(context, { note: () => {}, onHeadset: () => {} }).then((mic) => ({ mic, live }));
}

test("a call starts on the picked mic", async () => {
  pick("desk");
  const { mic } = await openMic();
  assert.deepEqual(heard(), ["desk"]);
  mic.stop();
  assert.deepEqual(heard(), []);
});

test("picking another mic mid-call moves the call to it and closes the old one", async () => {
  const { mic, live } = await openMic();
  assert.deepEqual(heard(), [system]);
  pick("desk");
  pick("buds");
  await settle();
  assert.equal(opened.length, 2, "only the last of two quick picks opens");
  assert.deepEqual(heard(), ["buds"]);
  assert.deepEqual([...live], ["buds"]);
  pick(null);
  await settle();
  assert.deepEqual(heard(), [system]);
  mic.stop();
});

test("an unplugged picked mic falls back to the system's, and returns when plugged back in", async () => {
  pick("buds");
  const { mic } = await openMic();
  connected = [system, "desk"];
  opened[0].stopped = true;
  opened[0].dispatchEvent(new Event("ended"));
  media.dispatchEvent(new Event("devicechange"));
  await settle();
  assert.deepEqual(heard(), [system]);
  connected = [system, "desk", "buds"];
  media.dispatchEvent(new Event("devicechange"));
  await settle();
  assert.deepEqual(heard(), ["buds"]);
  assert.equal(useAudioDeviceChoice.getState().mic?.id, "buds");
  mic.stop();
});

test("a failed switch keeps the mic the call has", async () => {
  const { mic } = await openMic();
  (media as unknown as { getUserMedia: () => Promise<never> }).getUserMedia = async () => { throw new DOMException("no", "NotAllowedError"); };
  pick("desk");
  await settle();
  assert.deepEqual(heard(), [system]);
  mic.stop();
});

test("a call that ended while a mic was opening leaves no mic on", async () => {
  const { mic } = await openMic();
  pick("desk");
  mic.stop();
  await settle();
  pick("buds");
  await settle();
  assert.deepEqual(heard(), []);
});
