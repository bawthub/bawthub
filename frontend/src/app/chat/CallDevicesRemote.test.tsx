/** TASK-3798: a call another window runs says nothing about this window's own devices. */
import "@/lib/testing/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useAudioDeviceChoice } from "../audioDevices";
import { useOpenMic } from "../micSignal";
import { useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";
import { CallCapsule } from "./CallCapsule";

Object.assign(globalThis, { requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} });
// The notice stays hidden while its bar has no width, which is always so without layout.
HTMLElement.prototype.getBoundingClientRect = () => ({ width: 300, height: 40, top: 500, right: 300, bottom: 540, left: 0, x: 0, y: 500 }) as DOMRect;
const desk = { kind: "audioinput", deviceId: "desk", label: "Microphone (Desk)" };
Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { enumerateDevices: async () => [desk], addEventListener: () => {}, removeEventListener: () => {} } });

const call = {
  inCall: true, isStarting: false, isMuted: false, isPaused: false, callDuration: 5, callBot: null, botLabel: "Ada",
  conversationPhase: "listening", voices: [], voiceId: null, micLevel: () => 0, setMuted: () => {}, setPaused: () => {}, hangUp: () => {},
} as unknown as VoiceCallControls;

const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function mountCapsule(controls = call, inComposer = false) {
  const host = document.createElement("div");
  if (inComposer) host.className = "composer-glass-panel";
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient()}>
      {inComposer && <div data-call-notice-slot />}
      <CallCapsule controls={controls} />
    </QueryClientProvider>
  ));
  // The first look for devices is asynchronous.
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return async () => { await act(async () => root.unmount()); host.remove(); };
}
const openMenu = () => act(async () => find("call-time")!.click());

beforeEach(() => {
  // The worst case for a stray warning: a silent mic, and a picked one that is unplugged.
  useAudioDeviceChoice.setState({ mic: { id: "gone", label: "Headset" }, speaker: null });
  useOpenMic.setState({ label: desk.label, signal: "silent" });
  useVoiceCallControls.setState({ localControls: null, remoteControls: null, controls: null });
});

test("a call this window runs shows its devices and their warning", async () => {
  useVoiceCallControls.getState().setControls(call);
  const done = await mountCapsule();
  assert.match(find("call-time")!.title, /no mic signal/);
  assert.match(find("call-device-notice")!.textContent!, /No mic signal/);
  await openMenu();
  assert.ok(find("call-devices"));
  assert.match(find("call-menu")!.textContent!, /Headset disconnected/);
  assert.ok(!find("call-devices-elsewhere"));
  await done();
});

test("TASK-4130: nothing floats over words waiting for the keyword; a disconnected device still does", async () => {
  // Its own device: an earlier test's menu already counted "gone" as seen.
  useAudioDeviceChoice.setState({ mic: { id: "gone-too", label: "Headset" }, speaker: null });
  useVoiceCallControls.getState().setControls(call);
  const done = await mountCapsule(call, true);
  assert.ok(find("call-device-notice")?.closest("[data-call-notice-slot]"), "the warning belongs in the composer row");
  const set = (s: Partial<ReturnType<typeof useVoiceCallControls.getState>>) => act(async () => useVoiceCallControls.setState(s));
  const waiting = { text: "Buy milk.", seconds: 0, deadline: Date.now(), keyword: "over and out" };
  await set({ pendingSubmit: waiting });
  assert.ok(!find("call-device-notice"));
  assert.match(find("call-time")!.title, /no mic signal/, "the amber sign still opens the menu");
  await set({ pendingSubmit: null, liveUserText: "buy milk", sendOnKeyword: true });
  assert.ok(!find("call-device-notice"), "from the first word");
  // Sent: the heard words, or the payload, can outlast the send, but nothing waits.
  await act(async () => useVoiceCallControls.getState().setControls({ ...call, conversationPhase: "waiting_llm" }));
  assert.match(find("call-device-notice")!.textContent!, /No mic signal/, "stale words don't hide it");
  await set({ pendingSubmit: waiting });
  assert.match(find("call-device-notice")!.textContent!, /No mic signal/, "nor does a stale payload");
  await set({ pendingSubmit: null });
  await act(async () => useVoiceCallControls.getState().setControls(call));
  assert.ok(!find("call-device-notice"));
  await set({ liveUserText: "", sendOnKeyword: false });
  assert.match(find("call-device-notice")!.textContent!, /No mic signal/);
  await act(async () => useOpenMic.setState({ signal: "sound" }));
  await set({ pendingSubmit: waiting });
  assert.match(find("call-device-notice")!.textContent!, /Headset disconnected/);
  await set({ pendingSubmit: null });
  await done();
});

test("a call another window runs points there instead, with no warning about this window's devices", async () => {
  useVoiceCallControls.getState().setRemoteControls(call);
  const done = await mountCapsule();
  assert.equal(find("call-time")!.title, "Call options");
  assert.ok(!find("call-device-notice"));
  await openMenu();
  assert.ok(!find("call-devices"));
  assert.equal(find("call-devices-elsewhere")!.textContent, "This call is using the avatar window. Pick its mic and speaker there.");
  assert.doesNotMatch(find("call-menu")!.textContent!, /disconnected|No sound/);
  // The call moves back here while the menu is open.
  await act(async () => { useVoiceCallControls.getState().setControls(call); useVoiceCallControls.getState().setRemoteControls(null); });
  assert.ok(find("call-devices"));
  assert.ok(!find("call-devices-elsewhere"));
  await done();
});

test("TASK-4199: a dropped connection shows a spinner and says so, muted or not, in either window; End still works", async () => {
  for (const isMuted of [false, true]) {
    for (const set of ["setControls", "setRemoteControls"] as const) {
      const dropped = { ...call, isMuted, reconnecting: true };
      useVoiceCallControls.setState({ localControls: null, remoteControls: null, controls: null });
      useVoiceCallControls.getState()[set](dropped);
      const done = await mountCapsule(dropped);
      assert.ok(find("call-reconnecting"));
      assert.ok(!find("call-mini-meter"));
      assert.equal(find("call-device-notice")!.textContent, "Connection lost. Reconnecting…");
      assert.equal((find("call-end") as HTMLButtonElement).disabled, false);
      // Words on screen carry the line themselves; nothing floats over their buttons.
      await act(async () => useVoiceCallControls.setState({ liveUserText: "is there a" }));
      assert.ok(!find("call-device-notice"));
      await act(async () => useVoiceCallControls.setState({ liveUserText: "" }));
      await done();
    }
  }
});
