// The call engine, mounted on a fake socket: starting a call, hanging up, and losing the connection.
import { FakeSocket } from "./fakeSocketRig";
import { win } from "./chat/RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import test, { afterEach, before, beforeEach, mock } from "node:test";
import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";

/** What the browser would have been asked to do, in order. */
let log: string[] = [];
let microphone = true;

const outputAnalyserRef = { current: null as unknown };
const callContext = {
  setIsInCall: (on: boolean) => { log.push(on ? "in call" : "not in call"); },
  setCallBot: () => {},
  isAvatarVisible: false,
  outputAnalyserRef,
  aiSpeakingRef: { current: false },
};
const processor = { current: null as unknown };
const audio = {
  setupAudio: async () => { log.push("audio ready"); processor.current = { outputAnalyser: {}, micAnalyser: null }; },
  startInput: () => { log.push("mic sending"); },
  shutdownAudio: () => { if (processor.current) log.push("mic closed"); processor.current = null; },
  audioProcessor: processor,
};
const microphoneAccess = {
  microphoneAccess: null,
  askMicrophoneAccess: async () => { log.push("mic asked"); return microphone; },
  releaseMicrophoneProbe: () => {},
};
const noAnimations = { visible: false, animations: [] };
mock.module("./VoiceCallContext", { namedExports: { useVoiceCall: () => callContext } });
mock.module("./useAudioProcessor", { namedExports: { useAudioProcessor: () => audio } });
mock.module("./useMicrophoneAccess", { namedExports: { useMicrophoneAccess: () => microphoneAccess } });
mock.module("./avatar/useAnimationCatalog", { namedExports: { useAvatarAnimations: () => noAnimations } });

let useVoiceCallEngine: typeof import("./useVoiceCallEngine").useVoiceCallEngine;
let useVoiceCallControls: typeof import("./voiceCallControls").useVoiceCallControls;
let useNotificationStore: typeof import("./notifications/useNotificationStore").useNotificationStore;
before(async () => {
  Object.assign(globalThis, { WebSocket: FakeSocket, Event: win.Event, CustomEvent: win.CustomEvent });
  ({ useVoiceCallEngine } = await import("./useVoiceCallEngine"));
  ({ useVoiceCallControls } = await import("./voiceCallControls"));
  ({ useNotificationStore } = await import("./notifications/useNotificationStore"));
});

let engine: ReturnType<typeof useVoiceCallEngine>;
let root: Root;
let historyReads: string[] = [];
let fetchMock: { mock: { restore(): void } };
const notices = () => useNotificationStore.getState().notifications.map((notice) => notice.message);

function Engine() {
  const current = useVoiceCallEngine({
    activeCallBot: "sample", selectedBot: "sample", userId: "sam", voice: "voice-1", voiceName: "Voice One",
    backendServerUrl: "https://example.test/api", minimized: true,
  });
  useEffect(() => { engine = current; });
  return null;
}

beforeEach(async () => {
  log = [];
  microphone = true;
  historyReads = [];
  FakeSocket.all = [];
  useNotificationStore.getState().clear();
  fetchMock = mock.method(globalThis, "fetch", async (input: string) => {
    if (input.startsWith("/api/chat/history")) historyReads.push(input);
    return Response.json({ messages: [] });
  });
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Engine />));
  log = []; // mounting reports "not in call" once
});
afterEach(async () => {
  await act(async () => root.unmount());
  fetchMock.mock.restore();
});

/** Press Call and let the socket connect. */
async function startCall(): Promise<FakeSocket> {
  await act(async () => { assert.equal(await engine.onConnectButtonPress(), true); });
  const socket = FakeSocket.all.at(-1);
  assert.ok(socket);
  await act(async () => socket.open());
  return socket;
}

test("a call opens the mic, then the socket, and sends audio only after the session is set up", async () => {
  const socket = await startCall();
  assert.deepEqual(log, ["mic asked", "audio ready", "in call", "mic sending"]);
  assert.equal(FakeSocket.all.length, 1);
  assert.match(socket.url, /^wss:\/\/example\.test\/api\/v1\/realtime\?page=/);
  assert.deepEqual(socket.protocols, ["realtime"]);
  assert.equal(socket.sent.length, 1);
  assert.equal(socket.sent[0].type, "session.update");
  const session = socket.sent[0].session as Record<string, unknown>;
  assert.deepEqual([session.bot_id, session.user_id, session.voice], ["sample", "sam", "voice-1"]);
  assert.equal(useVoiceCallControls.getState().callConnected, true);
  assert.deepEqual(notices(), []);
});

test("a refused microphone starts no call and says why", async () => {
  microphone = false;
  await act(async () => { assert.equal(await engine.onConnectButtonPress(), false); });
  assert.equal(FakeSocket.all.length, 0);
  assert.equal(engine.shouldConnect, false);
  assert.equal(engine.isStartingCall, false);
  assert.match(notices().join(), /Microphone access failed/);
});

test("hanging up closes the socket and the mic, reloads the chat, and reports no failure", async () => {
  const socket = await startCall();
  log = [];
  await act(async () => { await engine.onConnectButtonPress(); });
  assert.equal(socket.readyState, FakeSocket.CLOSED);
  assert.deepEqual(log, ["mic closed", "not in call"]);
  assert.equal(engine.shouldConnect, false);
  assert.equal(outputAnalyserRef.current, null);
  assert.equal(historyReads.length, 1);
  assert.equal(useVoiceCallControls.getState().callConnected, false);
  assert.equal(useVoiceCallControls.getState().callError, null);
  assert.deepEqual(notices(), []);
});

test("a dropped connection ends the call, closes the mic and says so; the next call starts clean", async () => {
  const socket = await startCall();
  log = [];
  await act(async () => socket.drop(1006));
  assert.deepEqual(log, ["mic closed", "not in call"]);
  assert.equal(engine.shouldConnect, false);
  assert.match(useVoiceCallControls.getState().callError ?? "", /interrupted \(code 1006\)/);
  assert.equal(notices().length, 1);

  const next = await startCall();
  assert.notEqual(next, socket);
  assert.equal(useVoiceCallControls.getState().callError, null);
  assert.equal(next.sent[0].type, "session.update");
  assert.equal(engine.shouldConnect, true);
});

test("a call speaks in the private conversation it starts from, and in one opened during it", async () => {
  const thread = (socket: FakeSocket) => (socket.sent.at(-1)!.session as Record<string, unknown>).session_id;
  const ordinary = await startCall();
  assert.equal(thread(ordinary), null);
  await act(async () => useVoiceCallControls.setState({ callThread: "private-1" }));
  assert.equal(thread(ordinary), "private-1");
  // Hanging up repaints from the private conversation, not the saved history.
  await act(async () => { await engine.onConnectButtonPress(); });
  assert.match(historyReads.at(-1)!, /session_id=private-1/);
  assert.equal(thread(await startCall()), "private-1");
  useVoiceCallControls.setState({ callThread: null });
});

test("a history reply that lands after switching conversations is not drawn into the other one", async () => {
  const { syncCanonicalTimeline } = await import("./useVoiceCallEngine");
  const { useChatStore } = await import("./chat/useChatStore");
  const { setCurrentDisplayedThread, clearDisplayedThread } = await import("./chat/threads/currentDisplayedThread");
  const shown = () => (useChatStore.getState().bots.sample?.messages ?? []).map((m) => m.content);
  /** Start a repaint on `from`, switch to `to`, then let the reply arrive. */
  const switchMidFetch = async (from: string | null, to: string | null) => {
    useVoiceCallControls.setState({ callThread: from });
    setCurrentDisplayedThread("sample", from);
    let arrive!: (response: Response) => void;
    const synced = syncCanonicalTimeline("sample", "sam", () => new Promise<Response>((resolve) => { arrive = resolve; }));
    setCurrentDisplayedThread("sample", to);
    useChatStore.getState().setMessages("sample", [{ id: "on-screen", role: "user", content: "on screen" }]);
    arrive(Response.json({ messages: [{ id: "late", role: "user", content: "late reply" }] }));
    return synced;
  };
  try {
    assert.equal(await switchMidFetch(null, "private-1"), false);
    assert.deepEqual(shown(), ["on screen"]);
    assert.equal(await switchMidFetch("private-1", null), false);
    assert.deepEqual(shown(), ["on screen"]);
    for (const same of [null, "private-1"]) {
      assert.equal(await switchMidFetch(same, same), true);
      assert.deepEqual(shown(), ["late reply"]);
    }
  } finally {
    clearDisplayedThread("sample");
    useVoiceCallControls.setState({ callThread: null });
  }
});
