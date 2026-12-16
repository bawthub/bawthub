import assert from "node:assert/strict";
import test from "node:test";
import { useVoicePlaybackStore } from "../chat/voice/voicePlaybackStore";
import { useResponseAudio } from "../chat/responseAudio/responseAudioStore";
import { gateDictationOnReadAloud } from "./readAloudGate";

function player(active: boolean) {
  const p = { active, stops: 0, stop: () => { p.stops += 1; p.active = false; } };
  return p;
}

test("starting dictation stops read-aloud already playing", () => {
  const bubble = player(true);
  const stream = { ...player(false), prime: () => {}, status: "idle" as never, error: null, speaking: false, getAnalyser: () => null, getSpokenText: () => null };
  useVoicePlaybackStore.setState({ bubble: { "bot-a": bubble }, stream: { "bot-b": stream } });
  let fired = 0;
  const off = gateDictationOnReadAloud(() => { fired += 1; });
  assert.equal(bubble.stops, 1);
  assert.equal(fired, 0);
  off();
  useVoicePlaybackStore.setState({ bubble: {}, stream: {} });
});

test("a tapped read-aloud mid-dictation ends it once; nothing after unsubscribe", () => {
  useVoicePlaybackStore.setState({ bubble: {}, stream: {} });
  let fired = 0;
  const off = gateDictationOnReadAloud(() => { fired += 1; });
  useVoicePlaybackStore.getState().setBubble("bot-a", player(false));
  assert.equal(fired, 0);
  useVoicePlaybackStore.getState().setBubble("bot-a", player(true));
  useVoicePlaybackStore.getState().setBubble("bot-b", player(true));
  assert.equal(fired, 1);
  off();
  const off2 = gateDictationOnReadAloud(() => { fired += 10; });
  off2();
  useVoicePlaybackStore.getState().setBubble("bot-a", player(true));
  assert.equal(fired, 1);
  useVoicePlaybackStore.setState({ bubble: {}, stream: {} });
});

test("a player still winding down after the stop does not end dictation", () => {
  const slow = { active: true, stop: () => {} };
  useVoicePlaybackStore.setState({ bubble: { "bot-a": slow }, stream: {} });
  let fired = 0;
  const off = gateDictationOnReadAloud(() => { fired += 1; });
  useVoicePlaybackStore.getState().setBubble("bot-a", { active: true, stop: () => {} });
  assert.equal(fired, 0);
  useVoicePlaybackStore.getState().setBubble("bot-a", { active: false, stop: () => {} });
  useVoicePlaybackStore.getState().setBubble("bot-a", { active: true, stop: () => {} });
  assert.equal(fired, 1);
  off();
  useVoicePlaybackStore.setState({ bubble: {}, stream: {} });
});

test("auto-voice on an incoming reply is not stopped and dictation keeps running", () => {
  useVoicePlaybackStore.setState({ bubble: {}, stream: {} });
  let fired = 0;
  const off = gateDictationOnReadAloud(() => { fired += 1; });
  const auto = player(true);
  useVoicePlaybackStore.getState().setStream("bot-a", Object.assign(auto, { prime: () => {}, status: "idle" as never, error: null, speaking: false, getAnalyser: () => null, getSpokenText: () => null }));
  assert.equal(auto.stops, 0, "stopping cancels the rest of the reply on the server (TASK-3244)");
  assert.equal(fired, 0);
  off();
  useVoicePlaybackStore.setState({ bubble: {}, stream: {} });
});

test("a tapped read-aloud on another message is seen while a stale one still shows active", () => {
  useVoicePlaybackStore.setState({ bubble: { "bot-a": { active: true, stop: () => {} } }, stream: {} });
  let fired = 0;
  const off = gateDictationOnReadAloud(() => { fired += 1; });
  useVoicePlaybackStore.getState().setBubble("bot-b", player(true));
  assert.equal(fired, 1);
  off();
  useVoicePlaybackStore.setState({ bubble: {}, stream: {} });
});

test("saved-audio Read aloud tapped mid-dictation ends it", () => {
  useVoicePlaybackStore.setState({ bubble: {}, stream: {} });
  useResponseAudio.setState({ playing: false });
  let fired = 0;
  const off = gateDictationOnReadAloud(() => { fired += 1; });
  useResponseAudio.setState({ playing: true });
  assert.equal(fired, 1);
  off();
  useResponseAudio.setState({ playing: false });
});

test("the live reply pauses for dictation and resumes after, even one that starts mid-dictation (TASK-3244)", () => {
  useVoicePlaybackStore.setState({ bubble: {}, stream: {} });
  useResponseAudio.setState({ liveActive: true, livePaused: false, playing: false });
  let fired = 0;
  const off = gateDictationOnReadAloud(() => { fired += 1; });
  assert.equal(useResponseAudio.getState().livePaused, true);
  // The turn goes idle (resetting the pause) and a new reply starts mid-dictation.
  useResponseAudio.setState({ liveActive: false, livePaused: false });
  useResponseAudio.setState({ liveActive: true });
  assert.equal(useResponseAudio.getState().livePaused, true);
  assert.equal(fired, 0);
  off();
  assert.equal(useResponseAudio.getState().livePaused, false);
  useResponseAudio.setState({ liveActive: false, livePaused: false });
});

test("a reply the user had paused stays paused after dictation", () => {
  useResponseAudio.setState({ liveActive: true, livePaused: true, playing: false });
  const off = gateDictationOnReadAloud(() => {});
  off();
  assert.equal(useResponseAudio.getState().livePaused, true);
  useResponseAudio.setState({ liveActive: false, livePaused: false });
});
