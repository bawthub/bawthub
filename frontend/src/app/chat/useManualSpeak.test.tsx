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
  outputRef: { current: { outputWorklet: { port: { postMessage() {} } } } },
  bufferedSecondsRef: { current: 0 },
  getBufferedSeconds: () => 0,
  setupOutput: async () => {},
  playOpusChunk() {},
  setOutputGain() {},
  resumeOutput() {},
  suspendOutput() {},
};
mock.module("@/lib/preferences", { namedExports: { usePreference: () => [1, () => {}] } });
mock.module("@/lib/useBots", { namedExports: { useBotBySlug: () => ({ bot: null, isLoading: false }) } });
mock.module("@/app/VoiceCallContext", { namedExports: { useVoiceCall: () => ({ setCurrentSpeakerId() {}, audioOutput }) } });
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
