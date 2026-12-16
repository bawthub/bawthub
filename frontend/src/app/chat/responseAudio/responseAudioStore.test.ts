import assert from "node:assert/strict";
import test from "node:test";
import {
  applyResponseAudioEvent, parseResponseAudio, reconcileHistoryAudio, refreshSavingEntries, registerLiveSink,
  resetResponseAudioForTests, setLivePaused, setLiveSpeech, useResponseAudio,
} from "./responseAudioStore";
import { formatAudioTime } from "./ResponseAudioPlayer";
import { isSpeechPlaying } from "../../nativeShell/speechActivity";

test("saved audio playing counts as speech, so the phone app pauses other music", () => {
  resetResponseAudioForTests();
  assert.equal(isSpeechPlaying(), false);
  useResponseAudio.setState({ playing: true });
  assert.equal(isSpeechPlaying(), true);
  useResponseAudio.setState({ playing: false });
  assert.equal(isSpeechPlaying(), false);
});

test("parse rejects unknown status and keeps duration", () => {
  assert.equal(parseResponseAudio({ status: "weird" }), null);
  assert.deepEqual(parseResponseAudio({ status: "partial", duration_ms: 1500, available: true }),
    { status: "partial", durationMs: 1500, available: true });
});

test("stream event updates the store; other events ignored", () => {
  resetResponseAudioForTests();
  assert.equal(applyResponseAudioEvent({ _type: "text_delta" }), false);
  assert.equal(applyResponseAudioEvent({ _type: "response_audio", assistant_message_id: "m1", status: "finalized", duration_ms: 2000, available: true }), true);
  assert.equal(useResponseAudio.getState().byId.m1?.status, "finalized");
});

test("resync lookup only asks for saving entries, bounded", async () => {
  resetResponseAudioForTests();
  const s = useResponseAudio.getState();
  s.set("a", { status: "recording", durationMs: null, available: false });
  s.set("b", { status: "finalized", durationMs: 1, available: true });
  const urls: string[] = [];
  await refreshSavingEntries((async (u: string) => { urls.push(u);
    return Response.json({ items: { a: { status: "finalized", duration_ms: 900, available: true } } }); }) as typeof fetch);
  assert.deepEqual(urls, ["/api/media/response-audio?message_ids=a"]);
  assert.equal(useResponseAudio.getState().byId.a?.status, "finalized");
  urls.length = 0;
  await refreshSavingEntries((async (u: string) => { urls.push(u); return Response.json({}); }) as typeof fetch);
  assert.equal(urls.length, 0);
});

test("time format", () => { assert.equal(formatAudioTime(65.9), "1:05"); });

test("history repairs a stale recording but never regresses a terminal state", () => {
  resetResponseAudioForTests();
  const s = useResponseAudio.getState();
  s.set("m", { status: "recording", durationMs: null, available: false });
  reconcileHistoryAudio("m", { status: "finalized", durationMs: 2000, available: true });
  assert.equal(useResponseAudio.getState().byId.m?.status, "finalized");
  reconcileHistoryAudio("m", { status: "recording", durationMs: null, available: false });
  assert.equal(useResponseAudio.getState().byId.m?.status, "finalized");
});

test("finalized history upgrades a provisional failure; playable audio never regresses (TASK-2464)", () => {
  resetResponseAudioForTests();
  useResponseAudio.getState().set("late", { status: "failed", durationMs: null, available: false });
  reconcileHistoryAudio("late", { status: "finalized", durationMs: 3000, available: true });
  assert.deepEqual(useResponseAudio.getState().byId.late, { status: "finalized", durationMs: 3000, available: true });
  reconcileHistoryAudio("late", { status: "failed", durationMs: null, available: false });
  assert.equal(useResponseAudio.getState().byId.late?.available, true, "available audio is kept");
});

test("live pause holds the live sink; a new live turn keeps the hold", () => {
  resetResponseAudioForTests();
  const calls: string[] = [];
  registerLiveSink({ hold: () => calls.push("hold"), release: () => calls.push("release") });
  setLiveSpeech(true);
  setLivePaused(true);
  setLiveSpeech(true); // turn_start re-woke the output: hold again
  setLivePaused(false);
  assert.deepEqual(calls, ["hold", "hold", "release"]);
  setLiveSpeech(false);
  assert.equal(useResponseAudio.getState().livePaused, false);
});

test("a picked replay holds live speech instead of overlapping it", () => {
  resetResponseAudioForTests();
  const calls: string[] = [];
  registerLiveSink({ hold: () => calls.push("hold"), release: () => calls.push("release") });
  setLiveSpeech(true);
  useResponseAudio.setState({ playing: true });
  setLiveSpeech(true); // incoming speech must not take the output back
  useResponseAudio.setState({ playing: false });
  setLiveSpeech(true);
  assert.deepEqual(calls, ["hold", "release"]);
});

test("turn_start during a picked replay reports the hold so output stays asleep", () => {
  resetResponseAudioForTests();
  registerLiveSink({ hold: () => {}, release: () => {} });
  assert.equal(setLiveSpeech(true), false);
  setLivePaused(true);
  assert.equal(setLiveSpeech(true), true);
  setLivePaused(false);
  setLiveSpeech(false);
});

test("unmounting one engine hands the live sink back to the other (TASK-3273)", () => {
  resetResponseAudioForTests();
  const pane: string[] = [];
  const avatar: string[] = [];
  const offPane = registerLiveSink({ hold: () => pane.push("hold"), release: () => pane.push("release") });
  const offAvatar = registerLiveSink({ hold: () => avatar.push("hold"), release: () => avatar.push("release") });
  offAvatar(); // pin returns to the call bot: the extra avatar engine unmounts
  setLiveSpeech(true);
  setLivePaused(true); // dictation over the next reply
  assert.deepEqual(pane.filter((c) => c === "hold").length >= 1, true);
  assert.deepEqual(avatar, []);
  setLivePaused(false);
  setLiveSpeech(false);
  offPane();
  setLivePaused(true);
  assert.equal(pane.filter((c) => c === "hold").length, 1, "an unregistered sink is never held");
  setLivePaused(false);
});
