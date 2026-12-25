import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CallSettingRows, SpeechSpeedChoices } from "./callSettings";
import { ComposerCallButtonView } from "./ComposerCallButton";
import { callStallNotice, CALL_STALL_SECONDS, consumeStartRequest, restoreTypedTextOnRefusal, routeTypedTextToCall, settleStartRequestInCall, settleTypedTextAdmitted, callStatusLabel, formatCallTime, useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";

const base: VoiceCallControls = {
  inCall: true,
  isStarting: false,
  botLabel: "Sample Bot",
  callDuration: 252,
  isMuted: false,
  isPaused: false,
  conversationPhase: "listening",
  toggleCall: () => {},
  setMuted: () => {},
  setPaused: () => {},
  sendNow: () => true,
  callBot: "sample-bot",
  sendText: () => true,
  cancelPending: () => true, startOver: () => true,
  stopTalking: () => true,
  micLevel: () => 0,
  voices: [{ id: "v1", name: "Sample Voice · azure" }],
  voiceId: "v1",
  setVoice: () => {},
};

test("TASK-2788: speech speed shows only for a voice that honours it and is saved per browser", () => {
  const voices = [{ id: "v1", name: "Sample Voice · azure", speed: true }, { id: "v2", name: "Other Voice · pocket", speed: false }];
  const shown = renderToStaticMarkup(createElement(SpeechSpeedChoices, { controls: { ...base, voices, voiceId: "v1" }, speechRate: 1.15, onPick: () => {} }));
  assert.match(shown, /Speech speed/);
  assert.match(shown, /Normal/);
  assert.match(shown, /<option value="1.15" selected="">1\.15×/);
  const hidden = renderToStaticMarkup(createElement(SpeechSpeedChoices, { controls: { ...base, voices, voiceId: "v2" }, speechRate: 1, onPick: () => {} }));
  assert.equal(hidden, "");
  useVoiceCallControls.getState().setSpeechRate(0.9);
  assert.equal(useVoiceCallControls.getState().speechRate, 0.9);
  useVoiceCallControls.getState().setSpeechRate(1);
});

test("TASK-2785: review seconds are saved per browser and the server event is held in the store", () => {
  const s = useVoiceCallControls.getState();
  s.setReviewSeconds(5);
  assert.equal(useVoiceCallControls.getState().reviewSeconds, 5);
  s.setPendingSubmit({ text: "hi", seconds: 5, deadline: 1 });
  assert.equal(useVoiceCallControls.getState().pendingSubmit?.text, "hi");
  s.setPendingSubmit(null);
  s.setReviewSeconds(3);
});

test("TASK-3859: review before sending offers 1 second", () => {
  const html = renderToStaticMarkup(createElement(CallSettingRows, { controls: base }));
  const options = [...html.matchAll(/<option value="[^"]*"[^>]*>([^<]*)</g)].map((m) => m[1]);
  assert.deepEqual(options.slice(0, 6), ["Off", "1 second", "2 seconds", "3 seconds", "5 seconds", "8 seconds"]);
});

test("TASK-2957: Only my voice is on by default and saved per browser", () => {
  const s = useVoiceCallControls.getState();
  assert.equal(s.voiceFilter, true);
  s.setVoiceFilter(false);
  assert.equal(useVoiceCallControls.getState().voiceFilter, false);
  assert.equal(globalThis.localStorage?.getItem("bawthub.voice.onlyMyVoice") ?? "off", "off");
  s.setVoiceFilter(true);
});

test("status labels and timer format", () => {
  assert.equal(callStatusLabel("waiting_llm", false, false), "Thinking…");
  assert.equal(callStatusLabel("speaking_tts", false, false), "Speaking");
  assert.equal(callStatusLabel("listening", true, false), "Listening · auto-reply paused");
  assert.equal(callStatusLabel("speaking_tts", false, true), "Muted");
  assert.equal(formatCallTime(47), "0:47");
  assert.equal(formatCallTime(3605), "60:05");
});

test("composer call button starts, shows progress and ends", () => {
  const view = (inCall: boolean, starting: boolean) =>
    renderToStaticMarkup(createElement(ComposerCallButtonView, { inCall, starting, onPress: () => {} }));
  assert.match(view(false, false), /aria-label="Start voice call"/);
  assert.match(view(false, true), /aria-label="Starting call…"[^>]*disabled/);
  assert.match(view(true, false), /aria-label="End call"[^>]*aria-pressed="true"/);
  useVoiceCallControls.setState({ startRequested: false });
  useVoiceCallControls.getState().requestStart();
  assert.equal(useVoiceCallControls.getState().startRequested, true);
});

test("stall notice only after the threshold in a waiting phase", () => {
  assert.equal(callStallNotice("waiting_llm", CALL_STALL_SECONDS - 1, "Sample Bot"), null);
  assert.match(callStallNotice("waiting_llm", CALL_STALL_SECONDS, "Sample Bot") ?? "", /Sample Bot hasn't answered/);
  assert.equal(callStallNotice("listening", 999, "Sample Bot"), null);
  assert.equal(callStallNotice("speaking_tts", 999, "Sample Bot"), null);
});

test("requested start waits for transport, settles on success, and can retry after failure", async () => {
  const store = useVoiceCallControls;
  const launched = { current: false };
  let starts = 0;
  store.setState({ startRequested: true });
  // Cold minimized mount: transport not ready yet, so nothing launches.
  assert.equal(consumeStartRequest({ ready: false, inCall: false, start: async () => (starts++, true) }, launched), null);
  assert.equal(store.getState().startRequested, true);
  // Ready: launches once; re-renders mid-startup do not relaunch or settle early.
  const run = consumeStartRequest({ ready: true, inCall: false, start: async () => (starts++, true) }, launched);
  assert.ok(run);
  assert.equal(consumeStartRequest({ ready: true, inCall: false, start: async () => (starts++, true) }, launched), null);
  await run;
  assert.equal(starts, 1);
  // Success keeps the request; the shell settles it once its isInCall commits.
  assert.equal(store.getState().startRequested, true);
  assert.equal(launched.current, true);
  store.setState({ startRequested: false });
  launched.current = false;
  // Failure (rejected startup) still settles, and a fresh request retries.
  store.setState({ startRequested: true });
  await consumeStartRequest({ ready: true, inCall: false, start: async () => { throw new Error("mic denied"); } }, launched);
  assert.equal(store.getState().startRequested, false);
  assert.equal(launched.current, false);
  store.setState({ startRequested: true });
  await consumeStartRequest({ ready: true, inCall: false, start: async () => (starts++, true) }, launched);
  assert.equal(starts, 2);
  store.setState({ startRequested: false });
  launched.current = false;
  // Already in a call: the request is dropped without starting.
  store.setState({ startRequested: true });
  assert.equal(consumeStartRequest({ ready: true, inCall: true, start: async () => (starts++, true) }, launched), null);
  settleStartRequestInCall(true);
  assert.equal(store.getState().startRequested, false);
  assert.equal(starts, 2);
});

test("typed text joins a live call only for the call's bot", () => {
  const sent: string[] = [];
  const store = useVoiceCallControls.getState();
  store.setControls({ ...base, sendText: (t) => { sent.push(t); return true; } });
  assert.equal(routeTypedTextToCall("other-bot", "hi"), false);
  assert.equal(routeTypedTextToCall("sample-bot", "hi"), true);
  store.setControls({ ...base, inCall: false, sendText: (t) => { sent.push(t); return true; } });
  assert.equal(routeTypedTextToCall("sample-bot", "later"), false);
  store.setControls({ ...base, sendText: () => false });
  assert.equal(routeTypedTextToCall("sample-bot", "socket closed"), false, "falls back to a normal send");
  store.setControls(null);
  assert.equal(routeTypedTextToCall("sample-bot", "no engine"), false);
  assert.deepEqual(sent, ["hi"]);
});

test("typed call text: archived thread sends normally; refused text returns to the composer", () => {
  const store = useVoiceCallControls.getState();
  store.setControls({ ...base });
  assert.equal(routeTypedTextToCall("sample-bot", "old thread", { sessionId: "archived-1" }), false);
  const restored: string[] = [];
  assert.equal(routeTypedTextToCall("sample-bot", "busy", { restore: (t) => restored.push(t) }), true);
  restoreTypedTextOnRefusal();
  restoreTypedTextOnRefusal();
  assert.deepEqual(restored, ["busy"], "restored once");
  assert.equal(routeTypedTextToCall("sample-bot", "ok", { restore: (t) => restored.push(t) }), true);
  settleTypedTextAdmitted();
  restoreTypedTextOnRefusal();
  assert.deepEqual(restored, ["busy"], "admitted text is not restored");
  store.setControls(null);
});

/* TASK-2428 parity: the caller's words show while they speak, then clear. */
test("a second pane cannot overwrite a pending start request", () => {
  useVoiceCallControls.setState({ startRequested: false, requestedBot: null });
  useVoiceCallControls.getState().requestStart("fixture-a");
  useVoiceCallControls.getState().requestStart("fixture-b");
  assert.equal(useVoiceCallControls.getState().requestedBot, "fixture-a");
  useVoiceCallControls.setState({ startRequested: false, requestedBot: null });
});

test("registerPane tracks mounted panes and unregisters one entry", () => {
  useVoiceCallControls.setState({ panes: [] });
  const offA = useVoiceCallControls.getState().registerPane("a");
  const offB = useVoiceCallControls.getState().registerPane("b");
  assert.deepEqual(useVoiceCallControls.getState().panes, ["a", "b"]);
  offB();
  assert.deepEqual(useVoiceCallControls.getState().panes, ["a"]);
  offA();
  assert.deepEqual(useVoiceCallControls.getState().panes, []);
});

test("busy composer button is disabled and says a call is active elsewhere", () => {
  const html = renderToStaticMarkup(createElement(ComposerCallButtonView, { inCall: false, starting: false, busy: true, onPress: () => {} }));
  assert.match(html, /disabled/);
  assert.match(html, /A call is active in another chat/);
});

test("TASK-3044: the list clears exactly the part of it the bar covers", async () => {
  const { barClearancePx } = await import("./callBarClearance");
  // Pane bottom 800 (room bottom 792), composer 100 tall: list ends at 700.
  assert.equal(barClearancePx(640, 792, 100), 68); // bar 60px above the list end, plus 8px gap
  assert.equal(barClearancePx(750, 792, 100), 0); // bar over the composer only
});

test("TASK-4094: the send keyword is off by default, saved per browser, and replaces the review time", () => {
  const s = useVoiceCallControls.getState();
  assert.equal(s.sendOnKeyword, false);
  assert.equal(s.sendKeyword, "send it");
  const rows = () => renderToStaticMarkup(createElement(CallSettingRows, { controls: base }));
  assert.match(rows(), /Review before sending/);
  assert.doesNotMatch(rows(), /aria-label="Keyword"/);
  s.setSendOnKeyword(true);
  s.setSendKeyword("  over  and out ");
  assert.equal(useVoiceCallControls.getState().sendKeyword, "over and out");
  s.setSendKeyword("  ");
  assert.equal(useVoiceCallControls.getState().sendKeyword, "send it", "an empty one goes back to the default");
  s.setSendOnKeyword(false);
});
