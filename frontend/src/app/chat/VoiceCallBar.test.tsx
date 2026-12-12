import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { LiveUserTranscript } from "./CallCaption";
import { PendingReview, SpeechSpeedChoices, VoiceCallBarView } from "./VoiceCallBar";
import { MIN_CALL_BAR_WIDTH, resizeWidth } from "./callBarPosition";
import { ComposerCallButtonView } from "./ComposerCallButton";
import { useLiveAvatarPrefs } from "../avatar/live/useLiveAvatarPrefs";
import { callStallNotice, CALL_STALL_SECONDS, consumeStartRequest, joinTranscript, nextSpokenSentence, restoreTypedTextOnRefusal, routeTypedTextToCall, settleStartRequestInCall, settleTypedTextAdmitted, callStatusLabel, formatCallTime, useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";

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
  cancelPending: () => true,
  stopTalking: () => true,
  micLevel: () => 0,
  voices: [{ id: "v1", name: "Sample Voice · azure" }],
  voiceId: "v1",
  setVoice: () => {},
};

test("TASK-2785: big labelled controls, Stop talking only while the bot talks", () => {
  const html = renderToStaticMarkup(createElement(VoiceCallBarView, { controls: base }));
  // TASK-2981: fixed-height round buttons; the bar's size never stretches them into pills.
  assert.match(html, /min-w-8 shrink .* h-11 /);
  // TASK-2951: labels truncate instead of pushing Mute and Hang up out of the bar.
  assert.doesNotMatch(html, /shrink-0 items-center justify-center gap-1 rounded-full px-2 h-8/);
  // TASK-2951: labels depend only on the bar's width (a browser has up to seven
  // buttons), never on which buttons show, so the row can't jump mid-call.
  assert.match(html, /hidden min-w-0 truncate @\[26rem\]:block">Hang up/);
  assert.doesNotMatch(html, /group-has-/);
  assert.doesNotMatch(html, /hidden sm:inline/);
  for (const t of ["Mute", "Pause auto-reply", "Send now", "Stop talking", "Call settings", "Hang up"]) {
    assert.match(html, new RegExp(`title="${t}"`));
  }
  assert.match(html, /data-testid="call-mic-meter"/);
  assert.match(html, /disabled="" class="[^"]*" title="Stop talking"/);
  const talking = renderToStaticMarkup(createElement(VoiceCallBarView, { controls: { ...base, conversationPhase: "speaking_tts" } }));
  assert.doesNotMatch(talking, /disabled="" class="[^"]*" title="Stop talking"/);
  assert.match(talking, /disabled="" class="[^"]*" title="Send now"/);
});

test("TASK-2785: review shows the heard text large with a countdown, Cancel, Edit and Send now", () => {
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(PendingReview, {
    controls: { ...base, conversationPhase: "review" },
    pending: { text: "turn on the lights", seconds: 3, deadline: Date.now() + 3000 },
  })));
  assert.match(html, /turn on the lights/);
  assert.match(html, /text-lg/);
  assert.match(html, /Sending in 3s/);
  for (const t of ["Cancel", "Edit in composer", "Send now"]) assert.match(html, new RegExp(`title="${t}"`));
  assert.equal(callStatusLabel("review", false, false), "Waiting to send…");
});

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

test("TASK-2957: Only my voice is on by default and saved per browser", () => {
  const s = useVoiceCallControls.getState();
  assert.equal(s.voiceFilter, true);
  s.setVoiceFilter(false);
  assert.equal(useVoiceCallControls.getState().voiceFilter, false);
  assert.equal(globalThis.localStorage?.getItem("bawthub.voice.onlyMyVoice") ?? "off", "off");
  s.setVoiceFilter(true);
});

test("call bar is hidden without a call and shows bot, timer, status and controls in one", () => {
  assert.equal(renderToStaticMarkup(createElement(VoiceCallBarView, { controls: null })), "");
  assert.equal(renderToStaticMarkup(createElement(VoiceCallBarView, { controls: { ...base, inCall: false } })), "");
  const html = renderToStaticMarkup(createElement(VoiceCallBarView, { controls: base }));
  assert.match(html, /Call with Sample Bot/);
  assert.match(html, /4:12/);
  assert.match(html, /Listening…/);
  assert.match(html, /title="Mute"/);
  assert.match(html, /title="Call settings"/);
  assert.match(html, /title="Hang up"/);
  // In-flow row, never a fixed overlay over the composer.
  assert.doesNotMatch(html, /\bfixed\b/);
});

test("call bar reports connecting while a requested call starts", () => {
  const html = renderToStaticMarkup(createElement(VoiceCallBarView, { controls: { ...base, inCall: false, isStarting: true } }));
  assert.match(html, /Connecting…/);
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
test("live transcript joins STT word deltas and clears at turn end", () => {
  const s = useVoiceCallControls.getState();
  s.clearLiveUserText();
  for (const d of ["I", "guess", "we", "lost", ",", "the", "words"]) s.appendLiveUserText(d);
  assert.equal(useVoiceCallControls.getState().liveUserText, "I guess we lost, the words");
  assert.equal(joinTranscript("hello ", "there"), "hello there");
  assert.equal(joinTranscript("", " first"), "first");
  const html = renderToStaticMarkup(createElement(LiveUserTranscript, { text: useVoiceCallControls.getState().liveUserText }));
  assert.match(html, /I guess we lost, the <span[^>]*>words<\/span>/);
  assert.match(html, /aria-live="polite"/);
  s.clearLiveUserText();
  assert.equal(renderToStaticMarkup(createElement(LiveUserTranscript, { text: useVoiceCallControls.getState().liveUserText })), "");
});

test("free-float drag stays where dropped, clamped to the room", async () => {
  const { dragPos, menuCorner, readCallBarPos } = await import("./VoiceCallBar");
  const room = { width: 300, height: 600 };
  // Dropped in the middle: stays there, no snapping.
  assert.deepEqual(dragPos({ left: 300, top: 600 }, -150, -300, room), { fx: 0.5, fy: 0.5 });
  // Flung past any edge: clamped on screen.
  assert.deepEqual(dragPos({ left: 300, top: 600 }, 900, -5000, room), { fx: 1, fy: 0 });
  assert.deepEqual(dragPos({ left: 0, top: 0 }, -40, 9000, room), { fx: 0, fy: 1 });
  // No room to move (bar as wide as the pane): pinned, never NaN.
  assert.deepEqual(dragPos({ left: 0, top: 0 }, 50, 50, { width: 0, height: 0 }), { fx: 0, fy: 0 });
  assert.equal(menuCorner({ fx: 0.2, fy: 0.1 }), "tl");
  assert.equal(menuCorner({ fx: 0.9, fy: 0.9 }), "br");
  assert.deepEqual(readCallBarPos(), { fx: 0.5, fy: 1 }, "defaults to bottom center without storage");
});

test("hang-up stays reachable: a hidden or covered bar drops to the bottom", async () => {
  const { reachablePos } = await import("./VoiceCallBar");
  const btn = { left: 340, top: 20, width: 32, height: 32 };
  const top = { fx: 0.7, fy: 0 };
  assert.deepEqual(reachablePos(top, btn, 390, 844, () => true), top);
  assert.deepEqual(reachablePos(top, btn, 390, 844, () => false), { fx: 0.7, fy: 1 });
  assert.deepEqual(reachablePos(top, { ...btn, top: -80 }, 390, 844, () => true), { fx: 0.7, fy: 1 });
  const bottom = { fx: 0.3, fy: 1 };
  assert.equal(reachablePos(bottom, btn, 390, 844, () => false), bottom);
  assert.equal(reachablePos(top, { left: 0, top: 0, width: 0, height: 0 }, 390, 844, () => false), top);
});

test("TASK-2981: resize width is clamped to the minimum and to the room", () => {
  assert.equal(resizeWidth(300, 50, 800), 350);
  assert.equal(resizeWidth(300, -500, 800), MIN_CALL_BAR_WIDTH);
  assert.equal(resizeWidth(300, 900, 800), 800);
  assert.equal(resizeWidth(300, 10, 60), MIN_CALL_BAR_WIDTH);
});

test("TASK-2863: one slim row with Replay and a settings panel; spoken sentence and volume", () => {
  const html = renderToStaticMarkup(createElement(VoiceCallBarView, { controls: base }));
  // TASK-2981: the row reflows to the bar's width (one row wide, two across narrow).
  assert.match(html, /data-testid="call-bar-row"[^>]*class="[^"]*grid-cols-\[repeat\(auto-fit,minmax\(2\.75rem,1fr\)\)\]/);
  assert.doesNotMatch(html, /flex-wrap items-center gap-1\.5/);
  assert.match(html, /title="Replay last reply"/);
  assert.match(html, /aria-expanded="false"[^>]*title="Call settings"/);
  assert.equal(nextSpokenSentence("", "Hello"), "Hello");
  assert.equal(nextSpokenSentence("Hello", "there."), "Hello there.");
  assert.equal(nextSpokenSentence("Hello there.", "Next"), "Next");
  assert.equal(nextSpokenSentence("Hi", ","), "Hi,");
  const s = useVoiceCallControls.getState();
  s.setVolume(1.7);
  assert.equal(useVoiceCallControls.getState().volume, 1.5);
  s.setVolume(0.4);
  assert.equal(useVoiceCallControls.getState().volume, 0.4);
  s.setVolume(1);
  s.appendBotSpeech("Sure.");
  s.appendBotSpeech("Next");
  assert.equal(useVoiceCallControls.getState().botSentence, "Next");
  s.clearBotSpeech();
});

test("live caption is large and readable", () => {
  const html = renderToStaticMarkup(createElement(LiveUserTranscript, { text: "what is the weather" }));
  assert.match(html, /chat-settings-popover/);
  assert.doesNotMatch(html, /italic/);
});

test("split screen: the call binds to the pane that started it and only that pane owns it", async () => {
  const { callBelongsToPane } = await import("./VoiceCallBar");
  useVoiceCallControls.getState().requestStart("pane-bot");
  assert.equal(useVoiceCallControls.getState().requestedBot, "pane-bot");
  assert.equal(callBelongsToPane(null, "pane-bot", "other-bot"), false);
  assert.equal(callBelongsToPane(null, "pane-bot", "pane-bot"), true);
  assert.equal(callBelongsToPane({ callBot: "pane-bot" }, null, "other-bot"), false);
  assert.equal(callBelongsToPane({ callBot: "pane-bot" }, null, "pane-bot"), true);
  useVoiceCallControls.setState({ startRequested: false, requestedBot: null });
});

test("closing the owning pane moves the bar to the first mounted pane without retargeting", async () => {
  const { callBelongsToPane } = await import("./VoiceCallBar");
  const call = { callBot: "pane-b" };
  // Owner mounted: only it shows the bar.
  assert.equal(callBelongsToPane(call, null, "pane-a", ["pane-a", "pane-b"]), false);
  assert.equal(callBelongsToPane(call, null, "pane-b", ["pane-a", "pane-b"]), true);
  // Owner closed or collapsed: the first remaining pane hosts hang-up.
  assert.equal(callBelongsToPane(call, null, "pane-a", ["pane-a"]), true);
  assert.equal(callBelongsToPane(call, null, "pane-c", ["pane-a", "pane-c"]), false);
});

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

test("TASK-2870: the bar has a live avatar switch in its title row, off by default", () => {
  const off = renderToStaticMarkup(createElement(VoiceCallBarView, { controls: base, avatarAvailable: true }));
  assert.match(off, /role="switch" aria-checked="false" aria-label="Live avatar"[^>]*data-testid="call-avatar-switch"/);
  const noBot = renderToStaticMarkup(createElement(VoiceCallBarView, { controls: { ...base, callBot: null }, avatarAvailable: true }));
  assert.doesNotMatch(noBot, /call-avatar-switch/);
});

test("TASK-2952: no avatar switch while the avatar service is unreachable, even if saved on", () => {
  useLiveAvatarPrefs.getState().setEnabled(base.callBot!, true);
  try {
    const html = renderToStaticMarkup(createElement(VoiceCallBarView, { controls: base }));
    assert.doesNotMatch(html, /call-avatar-switch/);
  } finally {
    useLiveAvatarPrefs.getState().setEnabled(base.callBot!, false);
  }
});

test("TASK-2871: the pop-out button shows only when the browser can pop out, and flips once popped", () => {
  const none = renderToStaticMarkup(createElement(VoiceCallBarView, { controls: base }));
  assert.doesNotMatch(none, /call-popout/);
  const can = renderToStaticMarkup(createElement(VoiceCallBarView, { controls: base, onPopOut: () => {} }));
  assert.match(can, /aria-label="Pop out call"[^>]*data-testid="call-popout"/);
  const popped = renderToStaticMarkup(createElement(VoiceCallBarView, { controls: base, onPopOut: () => {}, popped: true }));
  assert.match(popped, /aria-label="Back to the app"/);
});
