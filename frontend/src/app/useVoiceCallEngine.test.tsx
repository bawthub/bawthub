// The call engine, mounted on a fake socket: starting a call, hanging up, and losing the connection.
import { FakeSocket } from "./fakeSocketRig";
import { win } from "./chat/RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import test, { afterEach, before, beforeEach, mock, type TestContext } from "node:test";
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
};
const processor = { current: null as unknown };
const audio = {
  setupAudio: async () => { log.push("audio ready"); processor.current = { outputAnalyser: {}, micAnalyser: null }; },
  startInput: () => { log.push("mic sending"); },
  shutdownAudio: () => { if (processor.current) log.push("mic closed"); processor.current = null; },
  audioProcessor: processor,
};
const microphoneAccess = {
  askMicrophoneAccess: async () => { log.push("mic asked"); return microphone; },
  releaseMicrophoneProbe: () => {},
};
const noAnimations = { visible: false, animations: [] };
mock.module("./VoiceCallContext", { namedExports: { useVoiceCall: () => callContext } });
/** What the microphone's encoder calls with each page. */
let recorded: (page: Uint8Array) => void = () => {};
mock.module("./useAudioProcessor", { namedExports: { useAudioProcessor: (onRecorded: typeof recorded) => { recorded = onRecorded; return audio; } } });
mock.module("./useMicrophoneAccess", { namedExports: { useMicrophoneAccess: () => microphoneAccess } });
mock.module("./chat/voice/stopPlaybackForCall", { namedExports: { stopPlaybackForCall: () => { log.push("playback stopped"); } } });
mock.module("./avatar/useAnimationCatalog", { namedExports: { useAvatarAnimations: () => noAnimations } });

let useVoiceCallEngine: typeof import("./useVoiceCallEngine").useVoiceCallEngine;
let useVoiceCallControls: typeof import("./voiceCallControls").useVoiceCallControls;
let useNotificationStore: typeof import("@/lib/notifications/useNotificationStore").useNotificationStore;
before(async () => {
  Object.assign(globalThis, { WebSocket: FakeSocket, Event: win.Event, CustomEvent: win.CustomEvent });
  ({ useVoiceCallEngine } = await import("./useVoiceCallEngine"));
  ({ useVoiceCallControls } = await import("./voiceCallControls"));
  ({ useNotificationStore } = await import("@/lib/notifications/useNotificationStore"));
});

let engine: ReturnType<typeof useVoiceCallEngine>;
let root: Root;
let historyReads: string[] = [];
let fetchMock: { mock: { restore(): void } };
const notices = () => useNotificationStore.getState().notifications.map((notice) => notice.message);

function Engine() {
  const current = useVoiceCallEngine({
    activeCallBot: "sample", selectedBot: "sample", userId: "sam", voice: "voice-1", voiceName: "Voice One",
    backendServerUrl: "https://example.test/api",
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

test("a call stops playback, opens the mic, then the socket, and sends audio only after the session is set up", async () => {
  const socket = await startCall();
  assert.deepEqual(log, ["playback stopped", "mic asked", "audio ready", "in call", "mic sending"]);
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

test("a connection lost before the server set the call up ends it, closes the mic and says so; the next call starts clean", async () => {
  const socket = await startCall();
  log = [];
  await act(async () => socket.drop(1006));
  assert.deepEqual(log, ["mic closed", "not in call"]);
  assert.equal(engine.shouldConnect, false);
  assert.match(useVoiceCallControls.getState().callError ?? "", /couldn't connect, or was interrupted/);
  assert.equal(notices().length, 1);

  const next = await startCall();
  assert.notEqual(next, socket);
  assert.equal(useVoiceCallControls.getState().callError, null);
  assert.equal(next.sent[0].type, "session.update");
  assert.equal(engine.shouldConnect, true);
});

/** A call the server has set up, on a clock the test moves. */
async function liveCall(t: TestContext): Promise<FakeSocket> {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() });
  const socket = await startCall();
  await act(async () => socket.receive({ type: "session.updated" }));
  log = [];
  return socket;
}
const later = (t: TestContext, ms: number) => act(async () => { t.mock.timers.tick(ms); });
/** Answer the newest dial, up to the server's setup. */
async function answer(): Promise<FakeSocket> {
  const socket = FakeSocket.all.at(-1)!;
  await act(async () => socket.open());
  await act(async () => socket.receive({ type: "session.updated" }));
  return socket;
}
const sessionOf = (socket: FakeSocket) => socket.sent[0].session as { resumed?: { unsent_text: string; last_response: string | null }; paused: boolean };
const HEADER = Uint8Array.from([79, 103, 103, 83, ...Array(22).fill(0), 1, 8, ...Buffer.from("OpusHead")]);
const SOUND = Uint8Array.from([79, 103, 103, 83, ...Array(22).fill(0), 1, 8, 1, 2, 3, 4, 5, 6, 7, 8]);
const audioSent = (socket: FakeSocket) => socket.sent.filter((m) => m.type === "input_audio_buffer.append").length;

test("a dropped call dials again at once and goes on: same mic, mute, pause and time, and the unsent words once", async (t) => {
  const first = await liveCall(t);
  recorded(HEADER);
  recorded(SOUND);
  assert.equal(audioSent(first), 2);
  await act(async () => first.receive({ type: "response.created", event_id: "event_1" }));
  await act(async () => first.receive({ type: "conversation.item.input_audio_transcription.delta", delta: "buy milk" }));
  await act(async () => first.receive({ type: "bawthub.transcription_partial", text: "and" }));
  await act(async () => { engine.setIsMuted(true); engine.setIsPaused(true); });
  const { callSession } = useVoiceCallControls.getState();

  await act(async () => first.drop(1012));
  assert.equal(engine.reconnecting, true);
  assert.equal(engine.shouldConnect, true);
  assert.equal(useVoiceCallControls.getState().callConnected, true);
  assert.equal(useVoiceCallControls.getState().callSession, null);
  assert.equal(useVoiceCallControls.getState().liveUserText, "buy milk and");
  assert.equal(engine.sendNow(), false);
  recorded(SOUND); // said during the gap: heard by nobody
  await later(t, 0);
  assert.equal(FakeSocket.all.length, 2);

  const second = await answer();
  assert.equal(engine.reconnecting, false);
  assert.deepEqual([engine.isMuted, engine.isPaused], [true, true]);
  assert.deepEqual(sessionOf(second).resumed, { unsent_text: "buy milk and", last_response: "event_1" });
  assert.equal(sessionOf(second).paused, true);
  assert.deepEqual(second.sent.map((m) => m.type), ["session.update", "input_audio_buffer.append"], "the stream's header, and nothing from the gap");
  assert.equal(useVoiceCallControls.getState().liveUserText, "buy milk and");
  assert.notEqual(useVoiceCallControls.getState().callSession, callSession);
  assert.deepEqual(log, ["mic sending"], "the mic is never closed, and the call never ends");
  assert.deepEqual(notices(), []);

  // A setting changed later is an ordinary update, not another resume.
  await act(async () => engine.setIsPaused(false));
  assert.equal("resumed" in (second.sent.at(-1)!.session as object), false);
});

test("words in review when the call drops go back once; words waiting for an upload too, words already with the bot don't", async (t) => {
  const first = await liveCall(t);
  await act(async () => first.receive({ type: "conversation.item.input_audio_transcription.delta", delta: "uh buy milk" }));
  await act(async () => first.receive({ type: "bawthub.conversation_state", state: "review" }));
  await act(async () => first.receive({ type: "bawthub.pending_submit", text: "Buy milk.", seconds: 3 }));
  await act(async () => first.drop(1006));
  assert.equal(useVoiceCallControls.getState().pendingSubmit, null);
  await later(t, 0);
  const second = await answer();
  assert.equal(sessionOf(second).resumed?.unsent_text, "Buy milk.");
  await act(async () => second.receive({ type: "bawthub.conversation_state", state: "waiting_llm" }));
  await later(t, 10_000);
  await act(async () => second.drop(1006));
  await later(t, 0);
  const third = await answer();
  assert.equal(sessionOf(third).resumed?.unsent_text, "Buy milk.");
  await act(async () => third.receive({ type: "bawthub.conversation_state", state: "waiting_llm" }));
  await act(async () => third.receive({ type: "response.created", event_id: "reply" }));
  await later(t, 10_000);
  await act(async () => third.drop(1006));
  await later(t, 0);
  assert.equal(sessionOf(await answer()).resumed?.unsent_text, "");
});

test("a second drop asks only about replies after the ones the first resume accounted for", async (t) => {
  const says = (socket: FakeSocket, delta: string) => act(async () => socket.receive({ type: "conversation.item.input_audio_transcription.delta", delta }));
  const drop = async (socket: FakeSocket) => { await later(t, 10_000); await act(async () => socket.drop(1006)); await later(t, 0); };
  const first = await liveCall(t);
  await act(async () => first.receive({ type: "response.created", event_id: "seen" }));
  await says(first, "buy milk");
  await drop(first);
  const second = await answer();
  assert.deepEqual(sessionOf(second).resumed, { unsent_text: "buy milk", last_response: "seen" });

  // The server's answer is lost with this connection: the same question again.
  await drop(second);
  const third = await answer();
  assert.deepEqual(sessionOf(third).resumed, { unsent_text: "buy milk", last_response: "seen" });
  await act(async () => third.receive({ type: "bawthub.call_resumed", last_response: "unseen", words_sent: true }));
  assert.equal(useVoiceCallControls.getState().liveUserText, "");

  await says(third, "and bread");
  await drop(third);
  assert.deepEqual(sessionOf(await answer()).resumed, { unsent_text: "and bread", last_response: "unseen" });
});

test("Stop silences what is still heard, connected or not, and tells the server only while it is sending", async (t) => {
  let cuts = 0;
  const first = await liveCall(t);
  (processor.current as { cutReply?: () => void }).cutReply = () => { cuts++; useVoiceCallControls.setState({ botHeard: false }); };
  const hears = () => act(async () => useVoiceCallControls.setState({ botHeard: true }));
  const interrupts = (socket: FakeSocket) => socket.sent.filter((m) => m.type === "bawthub.interrupt").length;
  assert.equal(engine.stopTalking(), false);

  await act(async () => first.receive({ type: "bawthub.conversation_state", state: "speaking_tts" }));
  await hears();
  assert.equal(engine.stopTalking(), true);
  assert.deepEqual([cuts, interrupts(first)], [1, 1]);

  // The voice carries on from what had arrived when the connection drops.
  await hears();
  await act(async () => first.drop(1006));
  assert.equal(engine.stopTalking(), true);
  assert.deepEqual([cuts, interrupts(first)], [2, 1]);

  // Reconnected before it ran out: nothing on the server to stop.
  await later(t, 0);
  const second = await answer();
  await hears();
  assert.equal(engine.stopTalking(), true);
  assert.deepEqual([cuts, interrupts(second)], [3, 0]);
  assert.equal(engine.stopTalking(), false);
});

test("it keeps trying with pauses for 30 seconds, then ends and keeps the words", async (t) => {
  const first = await liveCall(t);
  await act(async () => first.receive({ type: "conversation.item.input_audio_transcription.delta", delta: "buy milk" }));
  await act(async () => useVoiceCallControls.setState({ controls: { callBot: "sample", conversationPhase: "listening", reconnecting: true, startOver: () => true } as never }));
  await act(async () => first.drop(1006));
  await later(t, 0);
  for (const pause of [500, 1000, 2000, 3000, 3000]) {
    const dialled = FakeSocket.all.length;
    await act(async () => FakeSocket.all.at(-1)!.drop(1006));
    await later(t, pause - 1);
    assert.equal(FakeSocket.all.length, dialled);
    await later(t, 1);
    assert.equal(FakeSocket.all.length, dialled + 1);
  }
  // A dial nobody answers is replaced too.
  const silent = FakeSocket.all.length;
  await later(t, 5_000);
  await later(t, 3_000);
  assert.equal(FakeSocket.all.length, silent + 1);
  assert.equal(engine.shouldConnect, true);
  await later(t, 30_000 - 9_500 - 8_000);
  assert.equal(engine.shouldConnect, false);
  assert.equal(engine.reconnecting, false);
  assert.deepEqual(log, ["mic closed", "not in call"]);
  assert.deepEqual(notices(), ["The call dropped and couldn't reconnect. Try calling again."]);
  const { getChatDraft, useChatUiStore } = await import("./chat/useChatUiStore");
  assert.equal(getChatDraft("sample"), "buy milk");
  useChatUiStore.getState().setDraft("sample", "");
  useVoiceCallControls.setState({ controls: null });
  const dialled = FakeSocket.all.length;
  await later(t, 60_000);
  assert.equal(FakeSocket.all.length, dialled);
});

test("End while reconnecting stops at once and says nothing", async (t) => {
  const first = await liveCall(t);
  await act(async () => first.drop(1006));
  assert.equal(engine.reconnecting, true);
  await act(async () => { await engine.onConnectButtonPress(); });
  assert.equal(engine.reconnecting, false);
  assert.deepEqual(log, ["mic closed", "not in call"]);
  await later(t, 60_000);
  assert.equal(FakeSocket.all.length, 1);
  assert.deepEqual(notices(), []);
});

test("a call the server ends or refuses is not dialled again", async (t) => {
  for (const code of [1000, 1008, 1011, 1013]) {
    const socket = await startCall();
    await act(async () => socket.receive({ type: "session.updated" }));
    await act(async () => socket.drop(code, "Limit reached"));
    assert.equal(engine.shouldConnect, false, String(code));
  }
  const socket = await liveCall(t);
  await act(async () => socket.drop(1006));
  await later(t, 0);
  await act(async () => FakeSocket.all.at(-1)!.open());
  await act(async () => FakeSocket.all.at(-1)!.receive({ type: "error", error: { type: "fatal", message: "full" } }));
  await act(async () => FakeSocket.all.at(-1)!.drop(1013, "Too many calls"));
  assert.equal(engine.shouldConnect, false);
  assert.equal(notices().filter((n) => /Too many calls/.test(String(n))).length, 1);
  assert.ok(!notices().some((n) => /full/.test(String(n))));
});

test("a call the server let go because the phone went quiet is dialled again", async (t) => {
  const first = await liveCall(t);
  await act(async () => first.drop(1011, "keepalive ping timeout"));
  assert.equal(engine.reconnecting, true);
  await later(t, 0);
  await answer();
  assert.deepEqual([engine.shouldConnect, engine.reconnecting], [true, false]);
  assert.deepEqual(notices(), []);
});

test("a connection that keeps dropping is one outage, so it slows down and ends", async (t) => {
  let socket = await liveCall(t);
  let dials = 0;
  for (let s = 0; engine.shouldConnect && s < 200; s++) {
    if (socket.readyState === FakeSocket.OPEN) await act(async () => socket.drop(1006));
    await later(t, 500);
    if (FakeSocket.all.at(-1) !== socket) { dials++; socket = await answer(); }
  }
  assert.equal(engine.shouldConnect, false);
  assert.ok(dials < 16, String(dials));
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
