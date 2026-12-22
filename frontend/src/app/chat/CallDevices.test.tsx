/** TASK-3798: what the microphone and speaker picker says and does. */
import "./RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { audioDeviceView, type DeviceKind } from "../audioDeviceView";
import { type AudioDevice, type AudioDeviceList, useAudioDeviceChoice } from "../audioDevices";
import type { MicSignal } from "../micSignal";
import { deviceNotice } from "./CallDeviceNotice";
import { CallDeviceChooser, CallDeviceRows, disconnectedText } from "./CallDevices";

Object.assign(globalThis, { requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} });

const desk = { id: "desk", label: "Microphone (Desk)" };
const buds = { id: "buds", label: "Headset (Buds) (Bluetooth)" };
const tv = { id: "tv", label: "TV (HDMI)" };
const budsOut = { ...buds, id: "buds-out" };
const LIST: AudioDeviceList = { mics: [desk, buds], speakers: [tv, budsOut], systemMic: desk.label, systemSpeaker: tv.label };
const NONE: AudioDeviceList = { mics: [], speakers: [], systemMic: null, systemSpeaker: null };

function view({ list = LIST, mic = null, speaker = null, open = null, signal = "sound", canSpeaker = true }: {
  list?: AudioDeviceList; mic?: AudioDevice | null; speaker?: AudioDevice | null; open?: string | null; signal?: MicSignal; canSpeaker?: boolean;
} = {}) {
  return audioDeviceView(list, { mic, speaker }, { label: open, signal }, { mic: true, speaker: canSpeaker });
}

async function mount(node: React.ReactNode) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  return { host, done: () => act(async () => root.unmount()) };
}
const text = (host: Element, id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;

beforeEach(() => useAudioDeviceChoice.setState({ mic: null, speaker: null }));

test("with nothing picked, both name the system's device", () => {
  const { mic, speaker } = view();
  assert.deepEqual([mic.onSystem, mic.name], [true, desk.label]);
  assert.deepEqual([speaker.onSystem, speaker.name], [true, tv.label]);
});

test("the open mic is named, with the browser's prefix removed", () => {
  const { mic } = view({ open: `Communications - ${buds.label}` });
  assert.deepEqual([mic.onSystem, mic.name], [true, buds.label]);
});

test("a pick that didn't open isn't shown as in use", () => {
  assert.equal(view({ mic: buds, open: buds.label }).mic.onSystem, false);
  const failed = view({ mic: buds, open: desk.label }).mic;
  assert.deepEqual([failed.onSystem, failed.name], [true, desk.label]);
});

test("an unplugged pick falls back to the system's and says so; an unnamed list says nothing", () => {
  const gone = view({ list: { ...LIST, mics: [desk], speakers: [tv] }, mic: buds, speaker: budsOut });
  assert.deepEqual([gone.mic.onSystem, gone.mic.name, gone.mic.disconnected], [true, desk.label, true]);
  assert.equal(disconnectedText(gone), `${buds.label} disconnected. Both devices are using the system default.`);
  const dying = view({ list: { ...LIST, mics: [desk] }, mic: buds, open: buds.label }).mic;
  assert.equal(dying.name, desk.label, "the unplugged mic isn't named as the one in use");
  const unnamed = view({ list: NONE, mic: buds });
  assert.deepEqual([unnamed.mic.disconnected, unnamed.mic.name], [false, buds.label]);
  assert.equal(disconnectedText(unnamed), null);
});

test("the warning: silence first, never while muted, a missing device only until seen", () => {
  const lost = view({ list: { ...LIST, mics: [desk] }, mic: buds, signal: "silent" });
  assert.match(deviceNotice(lost, false, "")!, /No mic signal/);
  assert.match(deviceNotice(lost, true, "")!, /disconnected/);
  assert.equal(deviceNotice(lost, true, buds.id), null);
  assert.equal(deviceNotice(view(), false, ""), null);
});

test("the rows report the mic's signal, and mute hides the meter", async () => {
  const rows = (props: Partial<React.ComponentProps<typeof CallDeviceRows>>) => <CallDeviceRows view={view()} level={() => 0} onChoose={() => {}} {...props} />;
  const cases: [Partial<React.ComponentProps<typeof CallDeviceRows>>, RegExp, boolean][] = [
    [{}, /Sound detected/, true],
    [{ view: view({ signal: "silent" }) }, /No sound detected/, true],
    [{ view: view({ signal: "silent" }), muted: true }, /^Muted$/, false],
    [{ test: { on: false, error: null, level: () => 0, toggle: () => {} } }, /Mic off/, false],
  ];
  for (const [props, status, meter] of cases) {
    const { host, done } = await mount(rows(props));
    assert.match(text(host, "call-mic-signal")!, status);
    assert.equal(!!host.querySelector('[role="meter"]'), meter);
    await done();
  }
});

test("where the browser can't choose a speaker, the row explains and opens nothing", async () => {
  const opened: DeviceKind[] = [];
  const { host, done } = await mount(<CallDeviceRows view={view({ canSpeaker: false })} level={() => 0} onChoose={(k) => opened.push(k)} />);
  assert.equal(host.querySelector('button[data-device="speaker"]') === null, true);
  assert.match(text(host, "call-device-speaker")!, /device’s sound settings/);
  await act(async () => host.querySelector<HTMLButtonElement>('button[data-device="mic"]')!.click());
  assert.deepEqual(opened, ["mic"]);
  await done();
});

test("picking a device saves it and goes back; the system default clears it", async () => {
  let backs = 0;
  const { host, done } = await mount(<CallDeviceChooser kind="speaker" view={view().speaker} onBack={() => { backs++; }} />);
  const options = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  assert.deepEqual(options.map((o) => o.getAttribute("aria-checked")), ["true", "false", "false"]);
  await act(async () => options[2].click());
  assert.deepEqual(useAudioDeviceChoice.getState().speaker, budsOut);
  await act(async () => options[0].click());
  assert.equal(useAudioDeviceChoice.getState().speaker, null);
  assert.equal(backs, 2);
  await done();
});

test("a disconnected pick is listed but can't be picked", async () => {
  const { host, done } = await mount(<CallDeviceChooser kind="mic" view={view({ list: { ...LIST, mics: [desk] }, mic: buds }).mic} onBack={() => {}} />);
  const options = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  assert.equal(options[0].getAttribute("aria-checked"), "true");
  assert.equal(options.at(-1)!.disabled, true);
  assert.match(options.at(-1)!.textContent!, /Disconnected/);
  await done();
});
