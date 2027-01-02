// A reply read aloud, then the chat page left mid-sentence: it goes quiet at once, and the shared
// speaker stays usable for the next page. Runs on the app's real voice provider and output queue.
import { FakeSocket } from "../fakeSocketRig";
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { afterEach, before, beforeEach, mock } from "node:test";
import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";

/** What reached the speaker, in order. */
let speaker: string[] = [];
const outputRef = { current: null as unknown };
const context = { state: "running", sampleRate: 48_000 };
const output = {
  outputRef,
  getBufferedSeconds: () => 0,
  setupOutput: async () => { outputRef.current ??= { audioContext: context, outputWorklet: { port: { postMessage: () => {} } }, outputAnalyser: null }; },
  playFrame: (frame: Float32Array) => { speaker.push(`play ${frame[0]}`); },
  sinkIdle: () => false,
  framesWritten: () => 0,
  resetOutput: () => { speaker.push("cut"); },
  // One page in, one frame out: the page's byte is the frame's sample.
  createTaggedDecoder: (onFrame: (tag: string, frame: Float32Array) => void, onAck?: (tag: string) => void) => ({
    context,
    decode: (tag: string, page: Uint8Array) => { onFrame(tag, Float32Array.of(page[0])); onAck?.(tag); },
    close: () => {},
  }),
  setOutputGain: () => {},
  suspendOutput: () => { speaker.push("rest"); },
  resumeOutput: () => { speaker.push("wake"); },
  shutdownOutput: () => { speaker.push("shut down"); outputRef.current = null; },
  setFrameTap: () => {},
  playOpusChunk: () => {},
};
mock.module("../useRealtimeAudioOutput", {
  namedExports: { useRealtimeAudioOutput: () => output, isSoundBlocked: () => false, onSoundBlockedChange: () => () => {} },
});
mock.module("../useBackendServerUrl", {
  namedExports: { useBackendServerUrl: () => "https://example.test/api", toWsUrl: (url: string) => url.replace(/^http/, "ws") },
});

let useStreamingVoice: typeof import("./useStreamingVoice").useStreamingVoice;
let VoiceCallProvider: typeof import("../VoiceCallContext").VoiceCallProvider;
before(async () => {
  Object.assign(globalThis, { WebSocket: FakeSocket, CustomEvent: win.CustomEvent });
  ({ useStreamingVoice } = await import("./useStreamingVoice"));
  ({ VoiceCallProvider } = await import("../VoiceCallContext"));
  const { useAppStore } = await import("@/lib/useAppStore");
  useAppStore.setState({ selectedUser: "sam" });
});

let voice: ReturnType<typeof useStreamingVoice>;
function ChatPage() {
  const current = useStreamingVoice({ enabled: true, voiceId: "voice-1", botId: "sample" });
  useEffect(() => { voice = current; });
  return null;
}

let root: Root;
/** The app shell, with or without the chat page on screen. */
const show = (page: "chat" | "elsewhere") =>
  act(async () => root.render(<VoiceCallProvider>{page === "chat" && <ChatPage />}</VoiceCallProvider>));
const page = (n: number) => btoa(String.fromCharCode(n));

beforeEach(() => {
  speaker = [];
  FakeSocket.all = [];
  root = createRoot(document.createElement("div"));
});
afterEach(() => act(async () => root.unmount()));

async function readAloud(turn: string, sample: number): Promise<FakeSocket> {
  const socket = FakeSocket.all.at(-1);
  assert.ok(socket);
  await act(async () => {
    socket.open();
    socket.receive({ type: "ready", gain: 1 });
    socket.receive({ type: "turn_start", turn_id: turn });
    socket.receive({ type: "audio", turn_id: turn, delta: page(sample) });
  });
  return socket;
}

test("leaving mid-reply cuts the sound and closes the voice socket; late audio stays silent", async () => {
  await show("chat");
  const socket = await readAloud("turn-1", 7);
  assert.match(socket.url, /bot_id=sample&user_id=sam&voice=voice-1/);
  assert.equal(voice.turnActive, true);
  assert.deepEqual(speaker.filter((entry) => entry.startsWith("play")), ["play 7"]);

  speaker = [];
  await show("elsewhere");
  assert.equal(socket.readyState, FakeSocket.CLOSED);
  assert.equal(speaker[0], "cut");
  assert.equal(speaker.at(-1), "rest");
  assert.equal(speaker.includes("shut down"), false);

  await act(async () => socket.receive({ type: "audio", turn_id: "turn-1", delta: page(8) }));
  assert.equal(speaker.some((entry) => entry.startsWith("play")), false);
  assert.equal(FakeSocket.all.length, 1); // left on purpose: nothing redials
});

test("coming back listens again and the next reply is heard", async () => {
  await show("chat");
  await readAloud("turn-2", 7);
  await show("elsewhere");
  speaker = [];
  await show("chat");
  assert.equal(FakeSocket.all.length, 2);
  await readAloud("turn-3", 9);
  assert.deepEqual(speaker.filter((entry) => entry.startsWith("play")), ["play 9"]);
});

test("the iPhone app reads what is allowed again before every connect, and an unallowed company never gets one", async (t) => {
  const { resetShellInfoForTests } = await import("@/lib/nativeShell");
  const { useOutsideAi } = await import("../nativeShell/outsideAi");
  const ONE = { id: "one", name: "Company One", bots: [], uses: [] };
  const TWO = { id: "two", name: "Company Two", bots: [], uses: ["cloud voices"] };
  const shell = win as unknown as { Capacitor?: unknown };
  const realFetch = globalThis.fetch;
  let list: () => Response = () => Response.json({ companies: [ONE] });
  shell.Capacitor = { nativePromise: async () => ({ capabilities: ["outsideAi"] }), addListener: () => ({ remove() {} }) };
  globalThis.fetch = (async () => list()) as typeof fetch;
  resetShellInfoForTests();
  useOutsideAi.setState({ applies: true, companies: [ONE], allowed: ["one"], asking: false });
  t.after(() => {
    delete shell.Capacitor;
    globalThis.fetch = realFetch;
    resetShellInfoForTests();
    useOutsideAi.setState({ applies: null, companies: null, allowed: [], asking: false });
  });
  const pass = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });

  await show("chat");
  await pass(20);
  assert.equal(FakeSocket.all.length, 1);

  // The list can't be read: it waits and tries again.
  list = () => Response.json({ error: "down" }, { status: 503 });
  await act(async () => { FakeSocket.all[0].open(); FakeSocket.all[0].receive({ type: "ready" }); FakeSocket.all[0].close(); });
  await pass(1_700);
  assert.equal(FakeSocket.all.length, 1);

  // A company was added and the page never heard: the redial finds out by itself.
  list = () => Response.json({ companies: [ONE, TWO] });
  await pass(3_300);
  assert.equal(FakeSocket.all.length, 1);
  assert.deepEqual(useOutsideAi.getState().companies, [ONE, TWO]);
  assert.equal(useOutsideAi.getState().asking, false);

  await act(async () => useOutsideAi.setState({ allowed: ["one", "two"] }));
  await pass(20);
  assert.equal(FakeSocket.all.length, 2);
});
