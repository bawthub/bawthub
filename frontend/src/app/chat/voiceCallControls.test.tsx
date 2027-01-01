import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CallSettingRows } from "./callSettings";
import { ComposerCallButtonView } from "./ComposerCallButton";
import { callStallNotice, CALL_STALL_SECONDS, consumeStartRequest, routeTypedTextToCall, settleStartRequestInCall, settleTypedText, useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";

const base: VoiceCallControls = {
  inCall: true,
  isStarting: false,
  botLabel: "Sample Bot",
  callDuration: 252,
  isMuted: false,
  isPaused: false,
  conversationPhase: "listening",
  hangUp: () => {},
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
  speed: null,
  setSpeed: () => {}, switchBot: () => {},
  setSpeaker: async () => true,
};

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

test("typed call text: archived thread sends normally; each text gets its own answer, once", () => {
  const store = useVoiceCallControls.getState();
  const sent: { attachments?: boolean | string[]; promptId?: string }[] = [];
  const session = (callSession: string | null) => store.setControls({ ...base, callSession, sendText: (_t, o) => { sent.push(o!); return true; } });
  session("s1");
  assert.equal(routeTypedTextToCall("sample-bot", "old thread", { sessionId: "archived-1" }), false);
  const heard: string[] = [];
  const type = (text: string, assetIds?: string[]) => {
    assert.equal(routeTypedTextToCall("sample-bot", text, {
      assetIds, restore: (t) => heard.push(`back ${t}`), admitted: () => heard.push(`in ${text}`), unsure: () => heard.push(`unsure ${text}`),
    }), true);
    return sent.at(-1)!.promptId!;
  };
  const one = type("one", ["asset-1"]);
  const two = type("two");
  assert.deepEqual(sent.map((s) => s.attachments), [["asset-1"], []], "each takes its own attachments, never the box's");
  settleTypedText(two, "admitted");
  assert.deepEqual(heard, ["in two"], "a later text doesn't answer for an earlier one");
  assert.equal(settleTypedText(one, "refused"), true);
  assert.equal(settleTypedText(one, "refused"), false);
  assert.deepEqual(heard, ["in two", "back one"]);

  type("three");
  session("s1");
  assert.equal(heard.length, 2, "still the same call");
  session("s2");
  assert.equal(heard.at(-1), "unsure three", "the call redialled");
  type("four");
  store.setControls(null);
  assert.equal(heard.at(-1), "unsure four", "the call ended");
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

test("a composer button that can't call now is dimmed, still takes a tap, and names the reason", () => {
  const html = renderToStaticMarkup(createElement(ComposerCallButtonView, { inCall: false, starting: false, blocked: "End the side chat before starting a call.", onPress: () => {} }));
  assert.match(html, /aria-disabled="true"/);
  assert.doesNotMatch(html, / disabled=/);
  assert.match(html, /aria-label="End the side chat before starting a call\."/);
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
