// The call engine, mounted on a fake socket: starting a call, hanging up, and losing the connection.
import type { Speaker } from "@/lib/wire/voice";
import { FakeSocket } from "./fakeSocketRig";
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { afterEach, before, beforeEach, mock, type TestContext } from "node:test";
import React, { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

/** What the browser would have been asked to do, in order. */
let log: string[] = [];
let microphone = true;
/** Errors the next attempts to open the call's audio end with. */
let stoppedAudio: Error[] = [];

const outputAnalyserRef = { current: null as unknown };
const callContext = {
  setIsInCall: (on: boolean) => { log.push(on ? "in call" : "not in call"); },
  setCallBot: (bot: string | null) => { if (bot) pinCall(bot); },
  isAvatarVisible: false,
  outputAnalyserRef,
};
const processor = { current: null as unknown };
const audio = {
  setupAudio: async () => { if (stoppedAudio.length) throw stoppedAudio.shift(); log.push("audio ready"); processor.current = { outputAnalyser: {}, micAnalyser: null }; },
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
let handover: unknown = null;
mock.module("./nativeShell/callHandover", { namedExports: { handsOverCalls: () => handover !== null, takeCallHandover: async () => { log.push("handover"); return handover; } } });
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

/** The call's bot and the voice each bot speaks with, as VoiceCallHost gives them to the engine. */
let pinCall: (bot: string) => void = () => {};
const voices: Record<string, string> = { sample: "voice-1", second: "voice-2" };
const speeds: Record<string, number> = { second: 1.2 };
let setSpeed: (speed: number | null) => void = () => {};

function Engine() {
  const [bot, setBot] = useState("sample");
  const [ownSpeed, setOwnSpeed] = useState<number | null>(null);
  useEffect(() => { pinCall = setBot; setSpeed = setOwnSpeed; }, []);
  const asked = useVoiceCallControls((s) => s.callSwitch?.bot ?? null);
  const current = useVoiceCallEngine({
    activeCallBot: bot, selectedBot: "sample", userId: "sam", voice: voices[bot], voiceName: "Voice One",
    speed: speeds[bot] ?? ownSpeed,
    backendServerUrl: "https://example.test/api",
    nextCallBot: asked && asked in voices ? { bot: asked, voice: voices[asked], voiceName: undefined, speed: speeds[asked] ?? null } : null,
  });
  useEffect(() => { engine = current; });
  return null;
}

beforeEach(async () => {
  log = [];
  microphone = true;
  stoppedAudio = [];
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
  await act(async () => { assert.equal(await engine.startCall(), true); });
  const socket = FakeSocket.all.at(-1);
  assert.ok(socket);
  await act(async () => socket.open());
  return socket;
}

test("a call stops playback, opens the mic, then the socket, and sends audio only after the session is set up", async () => {
  const socket = await startCall();
  assert.deepEqual(log, ["playback stopped", "mic asked", "audio ready", "in call", "mic sending"]);
  assert.equal(FakeSocket.all.length, 1);
  assert.match(socket.url, /^wss:\/\/example\.test\/api\/v1\/realtime\?page=\w+&browser=\w+$/);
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
  await act(async () => { assert.equal(await engine.startCall(), false); });
  assert.equal(FakeSocket.all.length, 0);
  assert.equal(engine.shouldConnect, false);
  assert.equal(engine.isStartingCall, false);
  assert.match(notices().join(), /Microphone access failed/);
});

test("page audio the phone keeps stopped is built once more; a second failure says what to do (TASK-4862)", async () => {
  const { PageAudioStopped } = await import("./nativeShell/handsFree");
  const stopped = () => new PageAudioStopped({ state: "suspended", frames: 30, resume: "no answer" });
  stoppedAudio = [stopped(), stopped(), new Error("never reached")];
  await act(async () => { assert.equal(await engine.startCall(), false); });
  assert.equal(stoppedAudio.length, 1, "two attempts");
  assert.equal(FakeSocket.all.length, 0);
  assert.match(notices().join(), /Close BawtHub from the app switcher/);
  useNotificationStore.getState().clear();
  stoppedAudio = [stopped()];
  await startCall();
  assert.deepEqual(notices(), []);
});

test("hanging up closes the socket and the mic, reloads the chat, and reports no failure", async () => {
  const socket = await startCall();
  log = [];
  await act(async () => { engine.hangUp(); });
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
async function liveCallFrom(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() });
  const socket = await startCall();
  const during = log;
  await act(async () => socket.receive({ type: "session.updated" }));
  return { socket, log: during };
}
const later = (t: TestContext, ms: number) => act(async () => { t.mock.timers.tick(ms); });
/** Answer the newest dial, up to the server's setup. */
async function answer(): Promise<FakeSocket> {
  const socket = FakeSocket.all.at(-1)!;
  await act(async () => socket.open());
  await act(async () => socket.receive({ type: "session.updated" }));
  return socket;
}
const sessionOf = (socket: FakeSocket) => socket.sent[0].session as { resumed?: { unsent_text: string; last_response: string | null; heard_words: number | null }; paused: boolean };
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
  assert.deepEqual(sessionOf(second).resumed, { unsent_text: "buy milk and", last_response: "event_1", heard_words: null });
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

test("words a live voice answered itself leave the live line, and don't go out again after a drop", async (t) => {
  const first = await liveCall(t);
  useVoiceCallControls.getState().clearLiveUserText();
  const says = (item_id: string, delta: string) => act(async () => first.receive({ type: "conversation.item.input_audio_transcription.delta", delta, item_id }));
  const done = (item: string, unsaved_text = "") => act(async () => first.receive({
    type: "conversation.item.input_audio_transcription.completed", item_ids: [item], unsaved_text }));
  await says("a", "what day");
  await act(async () => first.receive({ type: "response.created", event_id: "reply" }));
  await says("a", "is it");
  await says("b", "it is late");
  await done("a");
  assert.equal(useVoiceCallControls.getState().liveUserText, "it is late", "a slow save leaves newer words");
  await done("a");
  assert.equal(useVoiceCallControls.getState().liveUserText, "it is late");
  const { getChatDraft, useChatUiStore } = await import("./chat/useChatUiStore");
  useChatUiStore.getState().setDraft("sample", "");
  await done("b", "it is late");
  assert.equal(useVoiceCallControls.getState().liveUserText, "");
  assert.equal(getChatDraft("sample").trim(), "it is late", "words that weren't saved are kept in the box");
  useChatUiStore.getState().setDraft("sample", "");
  await act(async () => first.drop(1006));
  await later(t, 0);
  assert.equal(sessionOf(await answer()).resumed?.unsent_text, "");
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

test("TASK-4805: a call taken over from the phone's call screen goes on with its words, once", async (t) => {
  handover = { from_page: "phone", unsent_text: "remind me to", last_response: "seen", heard_words: 3 };
  t.after(() => { handover = null; });
  const first = await liveCallFrom(t);
  assert.deepEqual(first.log, ["playback stopped", "mic asked", "audio ready", "handover", "in call", "mic sending"], "asked once the mic is open, before anything is sent");
  assert.deepEqual(sessionOf(first.socket).resumed, handover);
  assert.equal(useVoiceCallControls.getState().liveUserText, "remind me to");
  await act(async () => first.socket.receive({ type: "bawthub.call_resumed", last_response: "seen", words_sent: false }));
  await act(async () => first.socket.drop(1012));
  await later(t, 0);
  assert.deepEqual(sessionOf(await answer()).resumed, { unsent_text: "remind me to", last_response: "seen", heard_words: null }, "a later drop is this page's own");
});

test("a second drop asks only about replies after the ones the first resume accounted for", async (t) => {
  const says = (socket: FakeSocket, delta: string) => act(async () => socket.receive({ type: "conversation.item.input_audio_transcription.delta", delta }));
  const drop = async (socket: FakeSocket) => { await later(t, 10_000); await act(async () => socket.drop(1006)); await later(t, 0); };
  const first = await liveCall(t);
  await act(async () => first.receive({ type: "response.created", event_id: "seen" }));
  await says(first, "buy milk");
  await drop(first);
  const second = await answer();
  assert.deepEqual(sessionOf(second).resumed, { unsent_text: "buy milk", last_response: "seen", heard_words: null });

  // The server's answer is lost with this connection: the same question again.
  await drop(second);
  const third = await answer();
  assert.deepEqual(sessionOf(third).resumed, { unsent_text: "buy milk", last_response: "seen", heard_words: null });
  await act(async () => third.receive({ type: "bawthub.call_resumed", last_response: "unseen", words_sent: true }));
  assert.equal(useVoiceCallControls.getState().liveUserText, "");

  await says(third, "and bread");
  await drop(third);
  assert.deepEqual(sessionOf(await answer()).resumed, { unsent_text: "and bread", last_response: "unseen", heard_words: null });
});

test("TASK-4301: a resume says how much of the last reply was heard, and nothing of one this page never got", async (t) => {
  const { CallWordClock } = await import("./chat/voice/callWordClock");
  const words = new CallWordClock({ onWord: () => {} });
  const first = await liveCall(t);
  Object.assign(processor.current!, { words, replyStarted: () => words.clear() });
  await act(async () => first.receive({ type: "response.created", event_id: "one" }));
  await act(async () => first.receive({ type: "response.text.delta", delta: "Milk", at: 0.7, end: 0.9 }));
  await act(async () => first.receive({ type: "response.text.delta", delta: "and", at: 0.95, end: 1.2 }));
  words.frame(1, false);
  const drop = async (socket: FakeSocket) => { await act(async () => socket.drop(1006)); await later(t, 0); };
  await drop(first);
  const second = await answer();
  assert.deepEqual(sessionOf(second).resumed, { unsent_text: "", last_response: "one", heard_words: 1 });
  await act(async () => second.receive({ type: "bawthub.call_resumed", last_response: "two", words_sent: false }));
  await later(t, 10_000);
  await drop(second);
  assert.deepEqual(sessionOf(await answer()).resumed, { unsent_text: "", last_response: "two", heard_words: 0 });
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

test("words waiting for a retry are kept by a hang-up and a redial; once they go out they aren't", async (t) => {
  const { unsentCallWords } = await import("./callUnsentWords");
  const kept = () => unsentCallWords({ ...useVoiceCallControls.getState(), controls: { callBot: "sample", conversationPhase: "waiting_llm" } as never });
  const first = await liveCall(t);
  await act(async () => first.receive({ type: "bawthub.conversation_state", state: "waiting_llm" }));
  await act(async () => first.receive({ type: "response.created", event_id: "one" }));
  assert.equal(kept(), "");
  await act(async () => first.receive({ type: "bawthub.words_waiting", text: "buy milk" }));
  assert.equal(kept(), "buy milk");
  await act(async () => first.drop(1006));
  await later(t, 0);
  const second = await answer();
  assert.equal(sessionOf(second).resumed?.unsent_text, "buy milk");
  await act(async () => second.receive({ type: "response.created", event_id: "two" }));
  assert.equal(kept(), "");
});

test("spoken words the server never took go in the message box; a lost reply's words don't", async (t) => {
  const { getChatDraft, useChatUiStore } = await import("./chat/useChatUiStore");
  useChatUiStore.getState().setDraft("sample", "");
  const socket = await liveCall(t);
  await act(async () => socket.receive({ type: "bawthub.voice_notice", text: "No reply.", refused: false, unsent_text: "", failed: true }));
  assert.equal(getChatDraft("sample"), "");
  await act(async () => socket.receive({ type: "bawthub.words_waiting", text: "buy milk" }));
  await act(async () => socket.receive({ type: "bawthub.voice_notice", text: "Not sent.", refused: true, unsent_text: "buy milk", failed: true }));
  assert.equal(useVoiceCallControls.getState().liveUserText, "", "only the box has them, so a hang-up can't add them twice");
  assert.equal(getChatDraft("sample").trim().toLowerCase(), "buy milk");
  assert.ok(notices().includes("Not sent."));
});

test("TASK-4330: words sent one by one get spaces; a live voice's pieces keep their own", async (t) => {
  const socket = await liveCall(t);
  const s = () => useVoiceCallControls.getState();
  const says = (deltas: string[], more = {}) => act(async () => {
    for (const delta of deltas) socket.receive({ type: "conversation.item.input_audio_transcription.delta", delta, ...more });
  });
  const answers = (deltas: string[], more = {}) => act(async () => {
    socket.receive({ type: "response.created", event_id: "r" });
    for (const delta of deltas) socket.receive({ type: "response.text.delta", delta, at: null, end: null, ...more });
  });
  await says(["", "buy", "milk", ","]);
  assert.equal(s().liveUserText, "buy milk,");
  await answers(["Buying", "it", "."]);
  assert.equal(s().botReply, "Buying it.");

  const live = { spaced: true };
  await says(["You're", " saying", " ", "that", " fi", "ve ", " o'clock", " ", "?"], { ...live, item_id: "a" });
  assert.equal(s().liveUserText, "You're saying that five o'clock?");
  await says(["And", " six"], { ...live, item_id: "b" });
  assert.equal(s().liveUserText, "You're saying that five o'clock? And six");
  await answers(["Two in the U.", "S. to", "day ", " .", " It's .", "5"], live);
  assert.equal(s().botReply, "Two in the U.S. today. It's .5");
});

test("TASK-4692: each line of Narrator's collects its words under its saved id", async (t) => {
  const socket = await liveCall(t);
  useVoiceCallControls.getState().clearLiveUserText();
  const line = () => useVoiceCallControls.getState().voiceLine;
  const says = (delta: string, line_id: string) => act(async () => socket.receive({ type: "response.text.delta", delta, at: null, end: null, spaced: true, line_id }));
  await act(async () => socket.receive({ type: "conversation.item.input_audio_transcription.delta", delta: "Hi?", spaced: true, item_id: "lv-a" }));
  await act(async () => socket.receive({ type: "response.created", event_id: "1" }));
  await says("Let me", "lv-1");
  await says(" check.", "lv-1");
  assert.equal(line()!.id, "lv-1");
  assert.equal(line()!.text, "Let me check.");
  assert.deepEqual(line()!.answers, ["lv-a"]);
  await act(async () => socket.receive({ type: "response.created", event_id: "3" }));
  await says("Bye.", "lv-2");
  assert.deepEqual([line()!.id, line()!.text], ["lv-2", "Bye."]);
  // TASK-4865: the line before stays until the chat has it.
  const said = () => useVoiceCallControls.getState().saidLines.map(({ id, text }) => `${id} ${text}`);
  assert.deepEqual(said(), ["lv-1 Let me check."]);
  // TASK-4751: words with no line of their own are the reply's, not more of the line before.
  await says("Everything in full.", "");
  assert.deepEqual([line()!.text, line()!.over], ["Bye.", true]);
  useVoiceCallControls.getState().dropVoiceLines("lv-1");
  assert.deepEqual([said(), line()!.id], [[], "lv-2"]);
  useVoiceCallControls.getState().dropVoiceLines("lv-2");
  assert.equal(line(), null);
});

test("TASK-4330: a failed turn stays marked until its failure is told or it is the caller's turn", async (t) => {
  const socket = await liveCall(t);
  const failed = () => useVoiceCallControls.getState().turnFailed;
  const state = (state: string) => act(async () => socket.receive({ type: "bawthub.conversation_state", state }));
  const reply = () => act(async () => socket.receive({ type: "response.created", event_id: "r" }));
  const fail = () => act(async () => socket.receive({ type: "bawthub.voice_notice", text: "No reply.", refused: false, unsent_text: "", failed: true }));
  await state("waiting_llm");
  await reply(); // "Let me look."
  await state("speaking_tts");
  await fail();
  await state("waiting_llm");
  assert.equal(failed(), true, "it only finished its sentence");
  await reply();
  await state("speaking_tts");
  assert.equal(failed(), true, "a pause while it tells of the failure");
  await state("waiting_llm");
  assert.equal(failed(), false, "other work goes on");
  await fail();
  await state("listening");
  assert.equal(failed(), false);
  await fail();
  await act(async () => { engine.hangUp(); });
  assert.equal(failed(), false, "the next call starts afresh");
});

test("End while reconnecting stops at once and says nothing", async (t) => {
  const first = await liveCall(t);
  await act(async () => first.drop(1006));
  assert.equal(engine.reconnecting, true);
  await act(async () => { engine.hangUp(); });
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
  await act(async () => { engine.hangUp(); });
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
    useChatStore.getState().setMessages("sample", []);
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
      // What came over the stream meanwhile stays.
      assert.deepEqual(shown(), ["late reply", "on screen"]);
    }
  } finally {
    clearDisplayedThread("sample");
    useVoiceCallControls.setState({ callThread: null });
  }
});

test("the call speaks at its bot's own speed, and blank is the voice's again", async () => {
  const socket = await startCall();
  const speed = (m: Record<string, unknown>) => (m.session as Record<string, unknown>).bot_speed;
  assert.equal(speed(socket.sent[0]), null);
  const before = socket.sent.length;
  await act(async () => setSpeed(1.3));
  await act(async () => setSpeed(null));
  assert.deepEqual(socket.sent.slice(before).map(speed), [1.3, null]);
});

test("who speaks is this call's own: asked for, sent again on a reconnect, gone with the bot", async (t) => {
  const sentSpeaker = (s: FakeSocket) => s.sent.filter((m) => m.type === "session.update" && "speaker" in (m.session as object)).map((m) => (m.session as Record<string, unknown>).speaker);
  const socket = await liveCall(t);
  assert.deepEqual(sentSpeaker(socket), [null], "the bot's own setting");
  const { setSpeaker } = engine;
  const told = (speaker: Speaker, error = "") => act(async () => socket.receive({ type: "bawthub.speaker", speaker, error }));
  const refused = assert.rejects(setSpeaker("openai"), /can't start/);
  await told("bot", "OpenAI Narrator can't start right now.");
  await refused;
  const done = setSpeaker("openai");
  await told("openai");
  await done;
  assert.equal(useVoiceCallControls.getState().speaker, "openai");
  assert.deepEqual(sentSpeaker(socket), [null, "openai", "openai"]);

  await act(async () => socket.drop(1006));
  await later(t, 0);
  const again = await answer();
  assert.deepEqual(sentSpeaker(again), ["openai"]);
  await act(async () => again.receive({ type: "bawthub.speaker", speaker: "openai", error: "" }));
  assert.equal(useVoiceCallControls.getState().speaker, "openai");
  const waiting = assert.rejects(setSpeaker("bot"), /another bot/);
  await moveCall(again, "s1", "second");
  await waiting;
});

/** The server asks to move the call, and moves it. */
async function moveCall(socket: FakeSocket, id: string, bot: string) {
  await act(async () => socket.receive({ type: "bawthub.call_switch_prepare", switch_id: id, bot_id: bot }));
  await act(async () => socket.receive({ type: "bawthub.call_switched", switch_id: id, bot_id: bot }));
}

test("a call goes on with another bot, and back, over the same connection and mic, and nothing is sent twice", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { showPrivateThread } = await import("./voiceCallControls");
  const { onAppEvent } = await import("@/lib/appEvents");
  const moved: string[] = [];
  const off = onAppEvent("app:call-moved", ({ botId, from }) => { moved.push(`${from} to ${botId}`); });
  const hide = showPrivateThread("second", "private-2");
  try {
    const socket = await startCall();
    const words: string[] = [];
    processor.current = { ...(processor.current as object), words: { add: (delta: string) => words.push(delta), end: () => {} } };
    useVoiceCallControls.setState({ liveUserText: "and ask about" });
    log = [];
    const before = socket.sent.length;
    await act(async () => socket.receive({ type: "bawthub.call_switch_prepare", switch_id: "s1", bot_id: "second" }));
    assert.deepEqual(socket.sent.slice(before), [
      { type: "bawthub.call_switch_ready", switch_id: "s1", voice: "voice-2", bot_speed: 1.2, session_id: "private-2" },
    ]);
    assert.deepEqual(moved, []);
    await act(async () => socket.receive({ type: "bawthub.call_switched", switch_id: "s1", bot_id: "second" }));
    assert.deepEqual(moved, ["sample to second"]);
    assert.equal(useVoiceCallControls.getState().callThread, "private-2");
    assert.equal(useVoiceCallControls.getState().liveUserText, "and ask about");
    await act(async () => socket.receive({ type: "response.text.delta", delta: "Hello" }));
    await moveCall(socket, "s2", "sample");
    await act(async () => { t.mock.timers.tick(1000); });
    assert.deepEqual(moved, ["sample to second", "second to sample"]);
    assert.deepEqual(words, [" Hello"]);
    // The two answers are all the page sent; the microphone never stopped.
    assert.deepEqual(socket.sent.slice(before).map((m) => m.type), ["bawthub.call_switch_ready", "bawthub.call_switch_ready"]);
    await act(async () => recorded(new Uint8Array([1, 2, 3])));
    assert.equal(socket.sent.at(-1)!.type, "input_audio_buffer.append");
    assert.equal(FakeSocket.all.length, 1);
    assert.ok(!log.includes("mic closed") && !log.includes("not in call"));
  } finally {
    off();
    hide();
    useVoiceCallControls.setState({ callThread: null });
  }
});

test("a bot picked by hand is asked for, and the old one goes quiet only once the call has moved", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const socket = await startCall();
  let cuts = 0;
  processor.current = { ...(processor.current as object), cutReply: () => { cuts++; } };
  const refused = () => useVoiceCallControls.getState().switchRefused;
  await act(async () => socket.receive({ type: "session.updated" }));
  await act(async () => engine.switchBot("gone"));
  assert.deepEqual(socket.sent.at(-1), { type: "bawthub.call_switch_request", bot_id: "gone" });
  await act(async () => socket.receive({ type: "bawthub.call_switch_refused", bot_id: "gone", reason: "bot_unavailable" }));
  assert.deepEqual([refused(), cuts], [{ bot: "gone", reason: "bot_unavailable" }, 0]);
  await act(async () => t.mock.timers.tick(6_000));
  assert.equal(refused(), null);
  await act(async () => engine.switchBot("second"));
  assert.equal(cuts, 0);
  await moveCall(socket, "s1", "second");
  assert.equal(cuts, 1);
  await moveCall(socket, "s2", "sample"); // asked for in words: the last ones play out
  assert.equal(cuts, 1);
  await act(async () => socket.drop(1006));
  const sent = socket.sent.length;
  await act(async () => engine.switchBot("second"));
  assert.deepEqual([refused()?.reason, socket.sent.length], ["connecting", sent]);
  await act(async () => t.mock.timers.tick(6_000));
});

test("a bot this page doesn't know gets no answer, so the call stays", async () => {
  const socket = await startCall();
  const before = socket.sent.length;
  await moveCall(socket, "s1", "unknown");
  assert.equal(socket.sent.length, before);
  assert.equal(useVoiceCallControls.getState().callSwitch, null);
});
