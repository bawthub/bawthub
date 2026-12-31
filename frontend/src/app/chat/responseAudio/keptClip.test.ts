import assert from "node:assert/strict";
import test, { after } from "node:test";
import { savedReplyFor } from "./savedReply";
import {
  adoptSavedReply, applyResponseAudioEvent, captureLiveFrame, cutLiveCapture, endBubbleSpeech, noteLiveTurn, noteTurnPrompt, pauseResponseAudio, playResponseAudio,
  readFrom, replyAudio, resetResponseAudioForTests, setLiveSpeech, startBubbleSpeech, stopReplay, toggleReply, useResponseAudio,
} from "./responseAudioStore";
import { registerLiveSink } from "./liveSink";
import { noteSpeechFrame } from "./replySpeech";
import { engagedReply, replyPhase } from "./responseAudioInfo";

class FakeAudio extends EventTarget {
  static last: FakeAudio;
  src = ""; currentTime = 0; duration = NaN; paused = true; preload = "";
  constructor() { super(); FakeAudio.last = this; }
  play() { this.paused = false; this.dispatchEvent(new Event("play")); return Promise.resolve(); }
  pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
}
(globalThis as unknown as { Audio: unknown }).Audio = FakeAudio;
after(() => resetResponseAudioForTests());

const RATE = 1000;
const say = (sec: number) => captureLiveFrame(new Float32Array(sec * RATE).fill(0.5), RATE);
const state = () => useResponseAudio.getState();
const audioEvent = (turn: string, id: string, status: string, available = false) =>
  applyResponseAudioEvent({ _type: "response_audio", turn_id: turn, assistant_message_id: id, status, available });
/** A bubble's read whose text the server spoke to the end. */
const readWhole = (...args: Parameters<typeof startBubbleSpeech>) => Object.assign(startBubbleSpeech(...args), { done: true, whole: true });
let backlog = 0;
function reset() {
  resetResponseAudioForTests();
  backlog = 0;
  registerLiveSink({ hold() {}, release() {}, buffered: () => backlog });
}
const phase = (id: string) => replyPhase(state(), id);

test("a finished read-aloud goes back to normal and replays from the captured clip", async () => {
  reset();
  readWhole("m1");
  assert.equal(phase("m1"), "idle", "nothing to pause before its first sound");
  say(3);
  assert.equal(phase("m1"), "playing");
  endBubbleSpeech("m1");
  assert.equal(phase("m1"), "idle");
  assert.equal(state().keptId, "m1");
  await playResponseAudio("m1");
  assert.match(FakeAudio.last.src, /^blob:/);
  FakeAudio.last.dispatchEvent(new Event("ended"));
  assert.equal(phase("m1"), "idle");
  assert.equal(state().activeId, null);
});

test("a stopped read keeps no clip, so the next one starts from the text", () => {
  for (const kind of ["bubble", "stream", "moved"]) {
    reset();
    if (kind === "stream") { setLiveSpeech(true, "t1"); audioEvent("t1", "m1", "recording"); }
    else startBubbleSpeech("m1");
    say(10);
    if (kind === "moved") readFrom("m1", 1, "nova");
    cutLiveCapture();
    assert.equal(state().keptId, null, kind);
    assert.equal(phase("m1"), "idle", kind);
    assert.equal(state().playing, false, kind);
  }
});

test("a read cut off by an error or a lost connection isn't kept: the next press reads the whole message", () => {
  reset();
  startBubbleSpeech("m1");
  say(5);
  endBubbleSpeech("m1"); // what arrived played out, but the server never said done
  assert.equal(phase("m1"), "idle");
  assert.equal(state().keptId, null);
});

test("a spoken reply is kept only when the server finished it", () => {
  const ends = {
    done: [{ type: "done" }],
    error: [{ type: "error" }],
    cancelled: [{ type: "done", cancelled: true }],
    "lost connection": [],
    "lost connection, then the rest": [{ type: "turn_start" }, { type: "audio", t: 0.08 }, { type: "done" }],
  };
  for (const [how, frames] of Object.entries(ends)) {
    reset();
    const turn_id = `ends ${how}`;
    noteSpeechFrame({ type: "turn_start", turn_id });
    noteSpeechFrame({ type: "audio", turn_id, t: 0.08 });
    audioEvent(turn_id, "m1", "recording");
    noteLiveTurn(turn_id);
    say(3);
    for (const frame of frames) noteSpeechFrame({ ...frame, turn_id });
    setLiveSpeech(false);
    assert.equal(state().keptId, how === "done" ? "m1" : null, how);
  }
});

test("the speaker plays the saved recording once it is ready, the clip until then", async () => {
  reset();
  setLiveSpeech(true, "t1");
  audioEvent("t1", "m1", "recording");
  say(4);
  setLiveSpeech(false);
  await playResponseAudio("m1");
  assert.match(FakeAudio.last.src, /^blob:/);
  stopReplay();
  audioEvent("t1", "m1", "finalized", true);
  await playResponseAudio("m1");
  assert.match(FakeAudio.last.src, /response-audio\/m1$/);
});

test("reading a reply again replaces its paused replay with the new read", async () => {
  reset();
  readWhole("m1");
  say(5);
  endBubbleSpeech("m1");
  await playResponseAudio("m1");
  pauseResponseAudio();
  assert.equal(phase("m1"), "paused");
  readWhole("m1");
  assert.equal(state().activeId, null);
  say(9);
  endBubbleSpeech("m1");
  await playResponseAudio("m1");
  assert.equal(state().durationSec, 9);
});

test("newer speech drops the held clip only when it really plays", () => {
  reset();
  readWhole("m1");
  say(2);
  endBubbleSpeech("m1");
  setLiveSpeech(true, "t2"); // announced, then skipped
  setLiveSpeech(false);
  assert.equal(state().keptId, "m1");
  setLiveSpeech(true, "t3");
  say(1);
  assert.equal(state().keptId, null);
});

test("a queued reply doesn't take over the capture of the one still playing", () => {
  reset();
  setLiveSpeech(true, "t1");
  audioEvent("t1", "m1", "recording");
  say(2);
  setLiveSpeech(true, "t2");
  noteLiveTurn("t1");
  say(2);
  assert.equal(state().liveMessageId, "m1");
  assert.equal(state().liveCapturedSec, 4);
  noteLiveTurn("t2");
  say(1);
  assert.equal(state().liveCapturedSec, 1);
});

test("a reply that goes quiet and speaks again keeps its first part", async () => {
  // The page may announce the turn again before its next frame (stall recovery).
  for (const announcedAgain of [false, true]) {
    reset();
    setLiveSpeech(true, "t1");
    audioEvent("t1", "m1", "recording");
    noteLiveTurn("t1");
    say(3);
    setLiveSpeech(false); // parked
    if (announcedAgain) setLiveSpeech(true, "t1");
    noteLiveTurn("t1");
    say(2);
    assert.equal(state().liveActive, true);
    assert.equal(state().liveCapturedSec, 5);
    setLiveSpeech(false);
    await playResponseAudio("m1");
    assert.equal(state().durationSec, 5);
  }
});

test("another reply played in the quiet gap: each keeps its own whole clip", () => {
  for (const idleBetween of [true, false]) {
    reset();
    audioEvent("t1", "m1", "recording");
    audioEvent("t2", "m2", "recording");
    noteLiveTurn("t1");
    say(3);
    if (idleBetween) setLiveSpeech(false);
    setLiveSpeech(true, "t2");
    noteLiveTurn("t2");
    say(4);
    assert.equal(engagedReply(state()), "m2");
    assert.equal(state().liveCapturedSec, 4);
    if (idleBetween) setLiveSpeech(false);
    noteLiveTurn("t1");
    say(2);
    assert.equal(engagedReply(state()), "m1");
    assert.equal(state().liveCapturedSec, 5);
  }
});

test("a reply whose first part was let go is neither marked nor kept as whole", () => {
  reset();
  noteSpeechFrame({ type: "turn_start", turn_id: "long" });
  noteSpeechFrame({ type: "word", turn_id: "long", text: "First.", at: 0.2 });
  noteSpeechFrame({ type: "audio", turn_id: "long", t: 0.08 });
  audioEvent("long", "m1", "recording");
  noteLiveTurn("long");
  say(3);
  for (const other of ["a", "b", "c"]) { noteLiveTurn(other); say(1); }
  noteLiveTurn("long");
  say(2);
  assert.equal(engagedReply(state()), "m1");
  assert.deepEqual(replyAudio("m1")?.words, []);
  setLiveSpeech(false);
  assert.equal(state().keptId, null);
});

test("speech resuming while its first part is replayed isn't also sent live", async () => {
  reset();
  audioEvent("t1", "m1", "recording");
  noteLiveTurn("t1");
  say(3);
  setLiveSpeech(false);
  await playResponseAudio("m1");
  noteLiveTurn("t1");
  assert.equal(say(2), false);
  pauseResponseAudio();
  setLiveSpeech(false);
  noteLiveTurn("t1"); // replay is paused now: the new speech is heard live
  assert.equal(say(1), true);
  assert.equal(state().activeId, null);
});

test("a live reply's position is what was heard, not what arrived", () => {
  reset();
  startBubbleSpeech("m1").words.push({ text: "Hi.", at: 0.2 });
  say(10);
  backlog = 6;
  assert.deepEqual(replyAudio("m1"), { position: 4, arrived: 10, duration: null, began: 0, from: undefined, words: [{ text: "Hi.", at: 0.2 }] });
});

test("pause and continue, live and replayed, from the one button", () => {
  reset();
  startBubbleSpeech("m1");
  say(4);
  toggleReply("m1", "nova");
  assert.equal(phase("m1"), "paused");
  assert.equal(state().livePaused, true);
  toggleReply("m1", "nova");
  assert.equal(phase("m1"), "playing");
  readFrom("m1", 1, "nova"); // now off the live output
  toggleReply("m1", "nova");
  assert.equal(phase("m1"), "paused");
  assert.equal(FakeAudio.last.paused, true);
  toggleReply("m1", "nova");
  assert.equal(phase("m1"), "playing");
});

test("Stop ends a replay only for the bot whose reply it is", async () => {
  reset();
  audioEvent("t1", "m1", "finalized", true);
  await playResponseAudio("m1", "nova");
  pauseResponseAudio();
  stopReplay("rook");
  assert.equal(phase("m1"), "paused");
  stopReplay("nova");
  assert.equal(phase("m1"), "idle");
});

test("picking another reply while one arrives gives the arriving one its sound back", async () => {
  reset();
  audioEvent("t0", "m2", "finalized", true);
  setLiveSpeech(true, "t1");
  audioEvent("t1", "m1", "recording");
  say(4);
  readFrom("m1", 1, "nova");
  assert.equal(say(1), false);
  await playResponseAudio("m2", "nova");
  assert.equal(phase("m1"), "paused", "held while the picked one plays");
  assert.equal(say(1), true);
  FakeAudio.last.dispatchEvent(new Event("ended"));
  assert.equal(phase("m1"), "playing");
});

// A reply still being written: no saved row, only its prompt is on screen.
const LIVE = "live-reply:p1";
const writing = [{ id: "m1", role: "assistant" as const }, { id: "p1", role: "user" as const }];
const saved = [...writing, { id: "m4", role: "assistant" as const, replyToMessageId: "p1" }];

test("a running replay moves to the saved row, not before it shows", async () => {
  reset();
  noteTurnPrompt({ turn_id: "t1", trigger_message_id: "p1" });
  setLiveSpeech(true, "t1");
  say(3);
  setLiveSpeech(false);
  await playResponseAudio(LIVE);
  audioEvent("t1", "m4", "recording");
  assert.equal(engagedReply(state()), LIVE);
  assert.equal(savedReplyFor(writing, LIVE, state().savedIds[LIVE]), undefined);
  assert.equal(savedReplyFor(saved, LIVE, state().savedIds[LIVE]), "m4");
  adoptSavedReply(LIVE, "m4");
  assert.equal(state().activeId, "m4");
  assert.equal(state().playing, true);
  setLiveSpeech(true, "t1");
  say(1);
  assert.equal(state().liveMessageId, "m4");
  assert.equal(state().liveCapturedSec, 4);
});

test("a read of a reply being written lasts through its save, but isn't kept: it lacks the rest", () => {
  for (const how of ["finish", "stop"]) {
    reset();
    startBubbleSpeech(LIVE);
    say(4);
    assert.equal(phase(LIVE), "playing");
    adoptSavedReply(LIVE, savedReplyFor(saved, LIVE)!);
    say(2);
    assert.equal(phase("m4"), "playing");
    if (how === "stop") cutLiveCapture();
    endBubbleSpeech(LIVE); // the footer still knows the read by its live key
    assert.equal(state().liveActive, false, how);
    assert.equal(state().keptId, null, how);
  }
});
