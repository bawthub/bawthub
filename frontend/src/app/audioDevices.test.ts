import assert from "node:assert/strict";
import { before, beforeEach, test } from "node:test";

let connected: string[];
let media: EventTarget;
class Output {
  sinkId = "";
  asked: string[] = [];
  async setSinkId(id: string) {
    this.asked.push(id);
    if (id && !connected.includes(id)) throw new DOMException("gone", "NotFoundError");
    this.sinkId = id;
  }
}
Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: Output });
Object.defineProperty(globalThis, "HTMLMediaElement", { configurable: true, value: Output });
type Module = typeof import("./audioDevices");
let canChooseSpeaker: Module["canChooseSpeaker"];
let followSpeaker: Module["followSpeaker"];
let listAudioDevices: Module["listAudioDevices"];
let speakerName: Module["speakerName"];
let useAudioDeviceChoice: Module["useAudioDeviceChoice"];
before(async () => {
  ({ canChooseSpeaker, followSpeaker, listAudioDevices, speakerName, useAudioDeviceChoice } = await import("./audioDevices"));
});

const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const pick = (id: string | null) => useAudioDeviceChoice.getState().setSpeaker(id ? { id, label: `The ${id}` } : null);
const output = () => new Output() as Output & HTMLMediaElement;

beforeEach(() => {
  connected = ["default", "communications", "buds", "tv"];
  media = Object.assign(new EventTarget(), {
    enumerateDevices: async () => connected.map((deviceId) => ({ kind: "audiooutput", deviceId, label: deviceId })),
  });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "Chrome/143", mediaDevices: media } });
  pick(null);
});

test("with nothing picked the output is left alone", async () => {
  const el = output();
  followSpeaker(el)();
  await settle();
  assert.deepEqual(el.asked, []);
  assert.equal(speakerName(""), "System default");
});

test("the output follows the pick until it is released", async () => {
  pick("tv");
  const el = output();
  const release = followSpeaker(el);
  await settle();
  assert.equal(el.sinkId, "tv");
  assert.equal(speakerName(el.sinkId), "The tv");
  pick("buds");
  pick("tv");
  pick("buds");
  await settle();
  assert.equal(el.sinkId, "buds");
  pick(null);
  await settle();
  assert.equal(el.sinkId, "");
  release();
  pick("tv");
  await settle();
  assert.equal(el.sinkId, "");
});

test("an unplugged speaker falls back to the system's and returns when plugged back in", async () => {
  pick("buds");
  const el = output();
  const release = followSpeaker(el);
  await settle();
  connected = ["default", "tv"];
  media.dispatchEvent(new Event("devicechange"));
  await settle();
  assert.equal(el.sinkId, "");
  assert.equal(speakerName(""), "System default (The buds not in use)");
  connected = ["default", "tv", "buds"];
  media.dispatchEvent(new Event("devicechange"));
  await settle();
  assert.equal(el.sinkId, "buds");
  release();
});

test("the list leaves out the browser's names for the system's own devices", async () => {
  assert.deepEqual((await listAudioDevices()).speakers.map((d) => d.id), ["buds", "tv"]);
});

test("no speaker choice where calls can't be steered", () => {
  assert.equal(canChooseSpeaker(), true);
  const { setSinkId } = Output.prototype;
  delete (Output.prototype as Partial<Output>).setSinkId;
  assert.equal(canChooseSpeaker(), false);
  Output.prototype.setSinkId = setSinkId;
});
