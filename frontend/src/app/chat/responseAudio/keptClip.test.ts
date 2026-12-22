import assert from "node:assert/strict";
import test, { after } from "node:test";
import { latestSpokenId, savedReplyFor } from "./latestSpoken";
import {
  adoptSavedReply, applyResponseAudioEvent, captureLiveFrame, cutLiveCapture, endBubbleSpeech, noteLiveTurn, noteTurnPrompt, pauseResponseAudio, playResponseAudio, playWholeResponseAudio,
  registerLiveSink, resetResponseAudioForTests, seekLiveSpeech, setLiveSpeech, startBubbleSpeech, useResponseAudio,
} from "./responseAudioStore";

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
let backlog = 0;
function reset() {
  resetResponseAudioForTests();
  backlog = 0;
  registerLiveSink({ hold() {}, release() {}, buffered: () => backlog });
}
const chat = ["m1", "m2", "m3"].map((id) => ({ id, role: "assistant" as const }));
const bar = () => latestSpokenId(chat, state(), false);

test("a finished read-aloud stays and replays from the captured clip", async () => {
  reset();
  startBubbleSpeech("m1");
  say(3);
  endBubbleSpeech("m1");
  assert.equal(bar(), "m1");
  assert.equal(state().keptSec, 3);
  await playResponseAudio("m1");
  assert.match(FakeAudio.last.src, /^blob:/);
});

test("stopping keeps only the part heard, for both kinds of clip", () => {
  for (const kind of ["bubble", "stream"]) {
    reset();
    if (kind === "bubble") startBubbleSpeech("m1");
    else { setLiveSpeech(true, "t1"); audioEvent("t1", "m1", "recording"); }
    say(10);
    backlog = 6;
    cutLiveCapture();
    assert.equal(state().keptSec, 4, kind);
    assert.equal(state().liveActive, false);
    assert.equal(bar(), "m1");
  }
});

test("stopping after a seek back keeps up to the furthest point heard", () => {
  reset();
  startBubbleSpeech("m1");
  say(10);
  backlog = 5;
  seekLiveSpeech("m1", 1);
  cutLiveCapture();
  assert.equal(state().keptSec, 5);
  assert.equal(state().playing, false);
  assert.equal(state().durationSec, 5, "the loaded clip is trimmed too");
});

test("a reply id that arrives after the stop still gets the bar", () => {
  reset();
  setLiveSpeech(true, "t1");
  say(2);
  cutLiveCapture();
  assert.equal(bar(), null);
  audioEvent("t1", "m1", "partial", true);
  assert.equal(bar(), "m1");
});

test("the speaker icon plays the whole saved reply over the cut clip", async () => {
  reset();
  setLiveSpeech(true, "t1");
  audioEvent("t1", "m1", "recording");
  say(4);
  backlog = 1;
  cutLiveCapture();
  audioEvent("t1", "m1", "finalized", true);
  await playResponseAudio("m1");
  assert.match(FakeAudio.last.src, /^blob:/);
  await playWholeResponseAudio("m1");
  assert.match(FakeAudio.last.src, /response-audio\/m1$/);
});

test("the speaker icon on an older saved reply takes the bar and keeps it", async () => {
  reset();
  audioEvent("t1", "m1", "finalized", true);
  startBubbleSpeech("m2");
  say(2);
  endBubbleSpeech("m2");
  assert.equal(bar(), "m2");
  await playWholeResponseAudio("m1");
  FakeAudio.last.pause();
  assert.equal(bar(), "m1");
  await playResponseAudio("m1");
  assert.match(FakeAudio.last.src, /response-audio\/m1$/);
  setLiveSpeech(true, "t3");
  audioEvent("t3", "m3", "recording");
  say(1);
  assert.equal(bar(), "m3");
});

test("reading a reply again replaces its paused replay with the new read", async () => {
  reset();
  startBubbleSpeech("m1");
  say(5);
  endBubbleSpeech("m1");
  await playResponseAudio("m1");
  const old = FakeAudio.last.src;
  pauseResponseAudio();
  startBubbleSpeech("m1");
  assert.equal(state().activeId, null); // the row follows the live read
  say(9);
  backlog = 1;
  cutLiveCapture();
  assert.equal(state().keptSec, 8);
  await playResponseAudio("m1");
  assert.notEqual(FakeAudio.last.src, old);
  assert.equal(state().durationSec, 8);
});

test("the bar moves only when newer speech really plays", () => {
  reset();
  startBubbleSpeech("m1");
  say(2);
  endBubbleSpeech("m1");
  setLiveSpeech(true, "t2"); // announced, then skipped
  setLiveSpeech(false);
  assert.equal(bar(), "m1");
  setLiveSpeech(true, "t3");
  audioEvent("t3", "m3", "recording");
  say(1);
  assert.equal(state().keptId, null);
  assert.equal(bar(), "m3");
});

test("a reply spoken on another page takes the bar once it can be replayed here", () => {
  reset();
  startBubbleSpeech("m1");
  say(2);
  endBubbleSpeech("m1");
  audioEvent("t2", "m2", "recording");
  assert.equal(bar(), "m1", "silent here: the bar stays where it was");
  audioEvent("t2", "m2", "finalized", true);
  assert.equal(bar(), "m2");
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

test("a reply that goes quiet and speaks again keeps its first part", () => {
  // The page may announce the turn again before its next frame (stall recovery).
  for (const announcedAgain of [false, true]) {
    reset();
    setLiveSpeech(true, "t1");
    audioEvent("t1", "m1", "recording");
    noteLiveTurn("t1");
    say(3);
    setLiveSpeech(false); // parked
    assert.equal(state().keptSec, 3);
    if (announcedAgain) setLiveSpeech(true, "t1");
    noteLiveTurn("t1");
    say(2);
    assert.equal(state().liveActive, true);
    assert.equal(state().liveCapturedSec, 5);
    setLiveSpeech(false);
    assert.equal(state().keptSec, 5);
    assert.equal(bar(), "m1");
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
    assert.equal(bar(), "m2");
    assert.equal(state().liveCapturedSec, 4);
    if (idleBetween) setLiveSpeech(false);
    noteLiveTurn("t1");
    say(2);
    assert.equal(bar(), "m1");
    backlog = 1;
    cutLiveCapture();
    assert.equal(state().keptSec, 4, "3 s, then 1 of the 2 s after the gap");
  }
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
  assert.equal(state().keptSec, 5);
  noteLiveTurn("t1"); // replay is paused now: the new speech is heard live
  assert.equal(say(1), true);
  assert.equal(state().activeId, null);
});

test("from history, the newest reply with saved audio has the bar", () => {
  reset();
  const saved = { status: "partial" as const, durationMs: 1000, available: true };
  const rows = [{ ...chat[0], responseAudio: saved }, { ...chat[1], responseAudio: saved }, chat[2]];
  assert.equal(latestSpokenId(rows, state(), false), "m2");
  assert.equal(latestSpokenId(rows, state(), true), null);
});

// A reply still being written: no saved row, only its prompt is on screen.
const LIVE = "live-reply:p1";
const writing = [...chat, { id: "p1", role: "user" as const }];
const saved = [...writing, { id: "m4", role: "assistant" as const, replyToMessageId: "p1" }];
const barIn = (messages: typeof saved | typeof writing) => latestSpokenId(messages, state(), false);

test("a reply still being written has the bar while it speaks and while its bot works", async () => {
  reset();
  audioEvent("t0", "m3", "saved", true);
  noteTurnPrompt({ turn_id: "t1", trigger_message_id: "p1" });
  setLiveSpeech(true, "t1");
  say(3);
  assert.equal(barIn(writing), LIVE, "not the older saved reply");
  setLiveSpeech(false);
  assert.equal(barIn(writing), LIVE);
  assert.equal(state().keptSec, 3);
  await playResponseAudio(LIVE);
  assert.match(FakeAudio.last.src, /^blob:/);
  pauseResponseAudio();
  setLiveSpeech(true, "t1");
  say(2);
  assert.equal(state().liveCapturedSec, 5, "the second half extends the clip");
  setLiveSpeech(false);
  assert.equal(barIn(writing), LIVE);
});

test("the bar and a running replay move to the saved row, not before it shows", async () => {
  reset();
  noteTurnPrompt({ turn_id: "t1", trigger_message_id: "p1" });
  setLiveSpeech(true, "t1");
  say(3);
  setLiveSpeech(false);
  await playResponseAudio(LIVE);
  audioEvent("t1", "m4", "recording");
  assert.equal(barIn(writing), LIVE);
  assert.deepEqual(state().spokenSinceKept, [], "its own save is not newer speech");
  assert.equal(savedReplyFor(writing, LIVE, state().savedIds[LIVE]), undefined);
  assert.equal(savedReplyFor(saved, LIVE, state().savedIds[LIVE]), "m4");
  adoptSavedReply(LIVE, "m4");
  assert.equal(barIn(saved), "m4");
  assert.equal(state().activeId, "m4");
  assert.equal(state().playing, true);
  setLiveSpeech(true, "t1");
  say(1);
  assert.equal(state().liveMessageId, "m4");
  assert.equal(state().liveCapturedSec, 4);
});

test("the speaker icon on a reply being written keeps its bar through the save", () => {
  for (const how of ["finish", "stop"]) {
    reset();
    startBubbleSpeech(LIVE);
    say(4);
    assert.equal(barIn(writing), LIVE);
    adoptSavedReply(LIVE, savedReplyFor(saved, LIVE)!);
    say(2);
    if (how === "stop") cutLiveCapture();
    endBubbleSpeech(LIVE); // the footer still knows the read by its live key
    assert.equal(state().liveActive, false, how);
    assert.equal(barIn(saved), "m4", how);
    assert.equal(state().keptSec, 6, how);
  }
});

test("a running reply has no bar until its first sound; the last one keeps its own", () => {
  reset();
  startBubbleSpeech("m3");
  say(2);
  endBubbleSpeech("m3");
  noteTurnPrompt({ turn_id: "t1", trigger_message_id: "p1" });
  setLiveSpeech(true, "t1");
  assert.equal(barIn(writing), "m3");
  say(1);
  assert.equal(barIn(writing), LIVE);
});
