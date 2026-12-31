import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { createRoot } from "react-dom/client";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => win.happyDOM.abort());

class FakeWS {
  static OPEN = 1;
  static last: FakeWS | null = null;
  readyState = 1;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { FakeWS.last = this; }
  send() {}
  close() { this.readyState = 3; }
}
Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: FakeWS });

const audioOutput = {
  outputRef: { current: {} },
  resetOutput() {},
  getBufferedSeconds: () => 0,
  setupOutput: async () => {},
  playOpusChunk() {},
  setOutputGain() {},
  resumeOutput() {},
  suspendOutput() {},
};
mock.module("@/lib/preferences", { namedExports: { usePreference: () => [1, () => {}] } });
mock.module("@/lib/useBots", { namedExports: { useBotBySlug: () => ({ bot: null, isLoading: false }) } });
// TASK-3492: read-aloud asks the output queue for the speaker first.
const played: Uint8Array[] = [];
audioOutput.playOpusChunk = ((b: Uint8Array) => { played.push(b); }) as typeof audioOutput.playOpusChunk;
let grant = true;
let grantsEnded = 0;
let loseOutput = () => {};
const arbiter = { manualStart: async (onLost: () => void) => { loseOutput = onLost; return grant ? { end: () => { grantsEnded++; } } : null; } };
const outputArbiter = { arbiter, state: { manual: false, speaking: null, queued: [], skipped: [] } };
mock.module("@/app/VoiceCallContext", { namedExports: { useVoiceCall: () => ({ outputArbiter, audioOutput }) } });
mock.module("@/app/useBackendServerUrl", {
  namedExports: { useBackendServerUrl: () => "http://backend", toWsUrl: (u: string) => u.replace(/^http/, "ws") },
});
mock.module("@/app/chat/useChatVoiceControls", {
  namedExports: { useChatVoiceControls: () => ({ effectiveVoiceId: "v1", ttsUp: true }) },
});

let mod: typeof import("./useManualSpeak");
before(async () => { mod = await import("./useManualSpeak"); });

test("socket closing without a done event clears the speaking state", async () => {
  let ctl!: ReturnType<typeof mod.useManualSpeakContext>;
  function Probe() { ctl = mod.useManualSpeakContext(); return null; }
  const root = createRoot(document.createElement("div") as unknown as Element);
  await act(async () => { root.render(<mod.ManualSpeakProvider selectedBot="snark"><Probe /></mod.ManualSpeakProvider>); });
  await act(async () => { ctl.speak("m1", "hello"); });
  const ws = FakeWS.last!;
  await act(async () => { ws.onmessage!({ data: JSON.stringify({ type: "audio", delta: btoa("x") }) }); });
  assert.equal(ctl.speakingId, "m1");
  await act(async () => { ws.onclose!(); await new Promise((r) => setTimeout(r, 400)); });
  assert.equal(ctl.speakingId, null, "speaker button must not stay stuck speaking");
  act(() => root.unmount());
});

test("a refused speaker grant keeps read-aloud silent", async () => {
  grant = false; played.length = 0;
  let ctl!: ReturnType<typeof mod.useManualSpeakContext>;
  function Probe() { ctl = mod.useManualSpeakContext(); return null; }
  const root = createRoot(document.createElement("div") as unknown as Element);
  await act(async () => { root.render(<mod.ManualSpeakProvider selectedBot="snark"><Probe /></mod.ManualSpeakProvider>); });
  await act(async () => { ctl.speak("m2", "hello"); });
  const ws = FakeWS.last!;
  await act(async () => { ws.onmessage?.({ data: JSON.stringify({ type: "audio", delta: btoa("x") }) }); });
  assert.equal(played.length, 0, "no audio without a grant");
  assert.equal(ctl.speakingId, null);
  grant = true;
  act(() => root.unmount());
});

test("TASK-3892: read-aloud during a call opens no stream and leaves the audio alone", async () => {
  const { setCallActive } = await import("./responseAudio/responseAudioStore");
  let resets = 0;
  audioOutput.resetOutput = () => { resets++; };
  let ctl!: ReturnType<typeof mod.useManualSpeakContext>;
  function Probe() { ctl = mod.useManualSpeakContext(); return null; }
  const root = createRoot(document.createElement("div") as unknown as Element);
  await act(async () => { root.render(<mod.ManualSpeakProvider selectedBot="snark"><Probe /></mod.ManualSpeakProvider>); });
  FakeWS.last = null;
  resets = 0;
  setCallActive(true);
  await act(async () => { ctl.speak("m3", "hello"); });
  assert.equal(FakeWS.last, null);
  assert.equal(resets, 0);
  assert.equal(ctl.loadingId, null);
  setCallActive(false);
  await act(async () => { ctl.speak("m3", "hello"); });
  assert.ok(FakeWS.last, "works again after the call");
  act(() => root.unmount());
});

test("leaving the page, or losing the output, ends the read and gives the output back", async () => {
  for (const how of ["leave", "lose"] as const) {
    let ctl!: ReturnType<typeof mod.useManualSpeakContext>;
    function Probe() { ctl = mod.useManualSpeakContext(); return null; }
    const root = createRoot(document.createElement("div") as unknown as Element);
    await act(async () => { root.render(<mod.ManualSpeakProvider selectedBot="snark"><Probe /></mod.ManualSpeakProvider>); });
    await act(async () => { ctl.speak("m4", "hello"); });
    const ws = FakeWS.last!;
    grantsEnded = 0;
    if (how === "lose") {
      await act(async () => { loseOutput(); });
      assert.equal(ctl.loadingId, null);
    }
    act(() => root.unmount());
    assert.equal(grantsEnded, 1, how);
    assert.equal(ws.readyState, 3, how);
  }
});

test("a read is kept for the next press only when the server finished it", async () => {
  const { captureLiveFrame, resetResponseAudioForTests, useResponseAudio } = await import("./responseAudio/responseAudioStore");
  for (const how of ["done", "error", "closed"] as const) {
    resetResponseAudioForTests();
    let ctl!: ReturnType<typeof mod.useManualSpeakContext>;
    function Probe() { ctl = mod.useManualSpeakContext(); return null; }
    const root = createRoot(document.createElement("div") as unknown as Element);
    await act(async () => { root.render(<mod.ManualSpeakProvider selectedBot="snark"><Probe /></mod.ManualSpeakProvider>); });
    await act(async () => { ctl.speak("m5", "One. Two."); });
    const ws = FakeWS.last!;
    await act(async () => { ws.onmessage!({ data: JSON.stringify({ type: "audio", delta: btoa("x") }) }); });
    captureLiveFrame(new Float32Array(1000).fill(0.5), 1000);
    await act(async () => {
      if (how === "closed") ws.onclose!();
      else ws.onmessage!({ data: JSON.stringify({ type: how, seq: 1 }) });
      await new Promise((r) => setTimeout(r, 400));
    });
    assert.equal(ctl.speakingId, null, how);
    assert.equal(useResponseAudio.getState().keptId, how === "done" ? "m5" : null, how);
    await act(async () => { ctl.speak("m5", "One. Two."); });
    assert.notEqual(FakeWS.last, ws, `${how}: another read asks the server again`);
    act(() => root.unmount());
  }
  resetResponseAudioForTests();
});
