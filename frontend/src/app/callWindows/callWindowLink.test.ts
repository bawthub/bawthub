import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { routeTypedTextToCall, settleTypedText, showPrivateThread, START_FROM_CALL_WINDOW, useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";
import { emitCallAttachmentEvent, onCallAttachmentEvent } from "../callAttachments";
import "../chat/testLocalStorage";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { getChatDraft } from "../chat/useChatUiStore";
import { createCallWindowLink, CUT_OFF_MS, type CallWindowLink, type Frame } from "./callWindowLink";

const store = useVoiceCallControls;
const fresh = store.getState();

const VOICES: VoiceCallControls["voices"] = [];

let frames: Frame[] = [];
let chosen: string[] = [];
let moved: string[] = [];
let notices: string[] = [];
let pressed: string[] = [];
let link: CallWindowLink;

function open(avatar: boolean) {
  link = createCallWindowLink({
    avatar,
    send: (frame) => { frames.push(frame); },
    chooseBot: (bot) => { chosen.push(bot); },
    callMoved: (bot, from) => { moved.push(`${from} to ${bot}`); },
    notice: (message) => { notices.push(message); },
    silence: () => {},
  });
  link.connected();
  frames = [];
}

/** The engine in this window, as VoiceCallHost publishes it. */
function engine(patch: Partial<VoiceCallControls> = {}) {
  const press = (name: string) => () => { pressed.push(name); return true; };
  store.getState().setControls({
    inCall: true, isStarting: false, botLabel: "Bot A", callDuration: 5, isMuted: false, isPaused: false,
    conversationPhase: "listening", callBot: "bot-a", voices: VOICES, voiceId: null,
    hangUp: press("hang_up"), setMuted: (v) => { pressed.push(`mute ${v}`); }, setPaused: () => {},
    sendNow: press("send_now"), sendText: press("send_text"), cancelPending: press("cancel"), startOver: press("start_over"),
    stopTalking: press("stop_talking"), micLevel: () => 0, setVoice: () => {},
    speed: 1.2, setSpeed: (v) => { pressed.push(`speed ${v}`); },
    switchBot: (bot) => { pressed.push(`switch ${bot}`); },
    setSpeaker: async (speaker) => { pressed.push(`speaker ${speaker}`); return true; },
    ...patch,
  });
}

const types = () => frames.map((f) => f.type);
const last = () => frames.at(-1)!;

beforeEach(() => {
  frames = []; chosen = []; moved = []; notices = []; pressed = [];
  store.setState(fresh, true);
});
afterEach(() => link.dispose());

it("the avatar moves to the bot in use, except during its own call", () => {
  open(true);
  link.receive({ type: "follow", bot_id: "bot-b" });
  assert.deepEqual(chosen, ["bot-b"]);
  link.receive({ type: "run", bot_id: "bot-a", state: {} });
  engine();
  link.receive({ type: "follow", bot_id: "bot-b" });
  assert.deepEqual(chosen, ["bot-b", "bot-a"]);
});

describe("browser window", () => {
  it("shows the call going on with another bot, and says so once", () => {
    open(false);
    link.receive({ type: "call", bot_id: "bot-a", running: true, state: { callDuration: 5 } });
    assert.deepEqual(moved, []);
    link.receive({ type: "call", bot_id: "bot-b", running: true, moved: true, state: { callDuration: 5 } });
    assert.equal(store.getState().controls?.callBot, "bot-b");
    link.receive({ type: "state", state: { botLabel: "Bot B" } });
    assert.deepEqual(moved, ["bot-a to bot-b"]);
  });

  it("asks the server where to start, and starts nothing here meanwhile", () => {
    open(false);
    store.getState().requestStart("bot-a", "composer-button");
    assert.equal(last().type, "start");
    assert.equal(last().bot_id, "bot-a");
    assert.equal(store.getState().startRequested, false);
    assert.equal(store.getState().controls?.isStarting, true);
  });

  it("starts here when the server says so, or is unreachable", () => {
    open(false);
    store.getState().requestStart("bot-a");
    assert.deepEqual(types(), ["start"]);
    assert.equal(store.getState().startRequested, false);
    link.receive({ type: "run", bot_id: "bot-a", state: {} });
    assert.equal(store.getState().startRequested, true);
    link.dispose();
    store.setState(fresh, true);
    open(false);
    link.disconnected();
    store.getState().requestStart("bot-a");
    assert.equal(store.getState().startRequested, true);
    assert.deepEqual(frames, []);
  });

  it("says so when the connection drops before the server answered a start", () => {
    open(false);
    store.getState().requestStart("bot-a");
    link.disconnected();
    assert.equal(notices.length, 1);
    assert.equal(store.getState().controls, null);
    assert.equal(store.getState().startRequested, false);
  });

  it("shows the avatar's call and sends it the button presses", () => {
    open(false);
    link.receive({ type: "call", bot_id: "bot-a", running: true, state: { callDuration: 3, conversationPhase: "speaking_tts", botReply: "Hello", voiceLine: { id: "lv-1", bot: "bot-a", text: "Hello", at: 1, answers: [], over: false }, saidLines: [{ id: "lv-0", bot: "bot-a", text: "One sec.", at: 0, answers: [], over: true }], botHeard: true, botSpeaking: true } });
    assert.equal(store.getState().voiceLine?.text, "Hello");
    assert.equal(store.getState().saidLines[0]?.text, "One sec.");
    assert.equal(store.getState().botSpeaking, true);
    const controls = store.getState().controls!;
    assert.equal(controls.inCall, true);
    assert.equal(controls.callDuration, 3);
    assert.equal(store.getState().botReply, "Hello");
    assert.equal(store.getState().botHeard, true);
    controls.setMuted(true);
    assert.deepEqual(last(), { type: "command", name: "mute", value: true });
    assert.equal(controls.stopTalking(), true);
    // The reply's end is still heard after the server has sent it all.
    link.receive({ type: "call", bot_id: "bot-a", running: true, state: { conversationPhase: "listening", botHeard: true } });
    assert.equal(store.getState().controls!.stopTalking(), true);
    link.receive({ type: "call", bot_id: "bot-a", running: true, state: { conversationPhase: "listening", botHeard: false } });
    assert.equal(store.getState().controls!.stopTalking(), false);
    link.receive({ type: "call", bot_id: "bot-a", running: true, state: { botReply: "Hello", botHeard: true } });
    controls.hangUp();
    assert.equal(last().name, "hang_up");
    link.receive({ type: "idle" });
    assert.equal(store.getState().controls, null);
    assert.equal(store.getState().botReply, "");
    assert.equal(store.getState().voiceLine, null);
    assert.deepEqual(store.getState().saidLines, []);
    assert.equal(store.getState().botHeard, false);
    assert.equal(store.getState().botSpeaking, false);
  });

  it("shows that the call is being dialled again, in the window running it and the one watching", () => {
    open(false);
    engine();
    engine({ reconnecting: true });
    assert.deepEqual(last(), { type: "state", state: { reconnecting: true } });
    link.dispose();
    store.setState(fresh, true);
    open(false);
    link.receive({ type: "call", bot_id: "bot-a", running: true, state: { callDuration: 3 } });
    link.receive({ type: "state", state: { reconnecting: true } });
    assert.equal(store.getState().controls!.reconnecting, true);
    link.receive({ type: "state", state: { reconnecting: false } });
    assert.equal(store.getState().controls!.reconnecting, false);
  });

  it("starts the caller's words over in the window that runs the call", () => {
    open(false);
    link.receive({ type: "call", bot_id: "bot-a", running: true, state: { callDuration: 3, conversationPhase: "listening", liveUserText: "wrong words" } });
    assert.equal(store.getState().controls!.startOver(), true);
    assert.equal(last().name, "start_over");
    assert.equal(store.getState().liveUserText, "");
    link.dispose();
    store.setState(fresh, true);
    open(false);
    engine();
    link.receive({ type: "command", name: "start_over" });
    link.receive({ type: "command", name: "set_speed", value: 1.4 });
    link.receive({ type: "command", name: "set_speed", value: null });
    link.receive({ type: "command", name: "set_speaker", value: "narrator" });
    assert.deepEqual(pressed, ["start_over", "speed 1.4", "speed null", "speaker narrator"]);
  });

  it("shows who speaks on the other window's call, and keeps it when the call moves here", () => {
    open(false);
    link.receive({ type: "call", bot_id: "bot-a", running: true, state: { callDuration: 3, conversationPhase: "review", speaker: "narrator" } });
    assert.equal(store.getState().controls!.cancelPending(), true);
    assert.equal(store.getState().speaker, "narrator", "dropping the words says nothing about who speaks");
    void store.getState().controls!.setSpeaker("bot");
    assert.deepEqual(last(), { type: "command", name: "set_speaker", value: "bot" });
    link.receive({ type: "run", bot_id: "bot-a", state: { callDuration: 3, speaker: "narrator" } });
    assert.equal(store.getState().resume?.speaker, "narrator");
  });

  it("has the window running the call move it to a picked bot, and hears why it couldn't", () => {
    open(true);
    link.receive({ type: "call", bot_id: "bot-a", running: true, state: { callDuration: 3 } });
    store.getState().controls!.switchBot("bot-b");
    assert.deepEqual(last(), { type: "command", name: "switch_bot", value: "bot-b" });
    assert.equal(store.getState().controls!.callBot, "bot-a");
    const refused = { bot: "bot-b", reason: "bot_unavailable" };
    link.receive({ type: "state", state: { switchRefused: refused } });
    assert.deepEqual(store.getState().switchRefused, refused);
    link.dispose();
    store.setState(fresh, true);
    open(false);
    engine();
    link.receive({ type: "command", name: "switch_bot", value: "bot-b" });
    assert.deepEqual(pressed, ["switch bot-b"]);
    store.setState({ switchRefused: refused });
    assert.deepEqual(last(), { type: "state", state: { switchRefused: refused } });
  });

  it("holds a mute pressed while the call is between windows", () => {
    open(false);
    link.receive({ type: "call", bot_id: "bot-a", running: false, state: { callDuration: 3 } });
    store.getState().controls!.setMuted(true);
    assert.equal(store.getState().controls!.isMuted, true);
    assert.deepEqual(frames, []);
    link.receive({ type: "call", bot_id: "bot-a", running: true, state: { callDuration: 4 } });
    assert.deepEqual(frames, [{ type: "command", name: "mute", value: true }]);
  });

  it("gives typed text back when the avatar's call refuses it", () => {
    open(false);
    link.receive({ type: "call", bot_id: "bot-a", running: true, state: {} });
    let restored = "";
    assert.equal(routeTypedTextToCall("bot-a", "hi", { restore: (t) => { restored = t; } }), true);
    link.receive({ type: "typed", promptId: last().promptId, outcome: "refused" });
    assert.equal(restored, "hi");
  });

  it("gives up its call at a quiet moment, and says so only once it is over", () => {
    open(false);
    engine({ conversationPhase: "speaking_tts" });
    assert.equal(last().type, "running");
    link.receive({ type: "release" });
    assert.deepEqual(pressed, []);
    engine({ conversationPhase: "listening", isMuted: true });
    assert.deepEqual(pressed, ["hang_up"]);
    assert.ok(!types().includes("released"));
    store.getState().setControls(null);
    assert.equal(last().type, "released");
    assert.equal((last().state as Frame).isMuted, true);
    // Still the same call on screen.
    assert.equal(store.getState().controls?.inCall, true);
  });

  it("does not cut the caller off to move the call", () => {
    open(false);
    engine();
    store.getState().appendLiveUserText("so I was");
    link.receive({ type: "release" });
    assert.deepEqual(pressed, []);
    store.getState().clearLiveUserText();
    assert.deepEqual(pressed, ["hang_up"]);
  });

  it("keeps its call when the avatar closed again", () => {
    open(false);
    engine({ conversationPhase: "speaking_tts" });
    link.receive({ type: "release" });
    link.receive({ type: "keep" });
    engine({ conversationPhase: "listening" });
    assert.deepEqual(pressed, []);
  });

  it("takes the call back where it left off", () => {
    open(false);
    link.receive({ type: "call", bot_id: "bot-a", running: true, state: { callDuration: 61, isMuted: true } });
    link.receive({ type: "run", bot_id: "bot-a", state: { callDuration: 61, isMuted: true }, notice: "why" });
    const s = store.getState();
    assert.equal(s.startRequested, true);
    assert.equal(s.requestedBot, "bot-a");
    assert.deepEqual(s.resume, { seconds: 61, muted: true, paused: false, speaker: null });
    assert.equal(s.remoteControls, null);
    assert.deepEqual(notices, ["why"]);
    engine();
    assert.equal(last().type, "running");
  });

  it("keeps its own call through a lost connection and reports it again", () => {
    open(false);
    engine();
    link.disconnected();
    assert.deepEqual(pressed, []);
    link.connected();
    assert.deepEqual(types(), ["running", "running"]);
  });

  it("frees a start that failed while it was cut off", () => {
    open(false);
    link.receive({ type: "run", bot_id: "bot-a", state: {} });
    link.disconnected();
    store.getState().clearStartRequest();
    frames = [];
    link.connected();
    assert.deepEqual(types(), ["failed"]);
  });

  it("frees a call that was hung up while it was cut off", () => {
    open(false);
    engine();
    link.disconnected();
    store.getState().setControls(null);
    frames = [];
    link.connected();
    assert.deepEqual(types(), ["failed"]);
  });

  describe("cut off for long", () => {
    beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
    afterEach(() => mock.timers.reset());

    it("gives up a start still waiting for the microphone", () => {
      open(false);
      link.receive({ type: "run", bot_id: "bot-a", state: {} });
      engine({ inCall: false, isStarting: true });
      link.disconnected();
      mock.timers.tick(CUT_OFF_MS);
      assert.equal(notices.length, 1);
      // The microphone opens after all: the call must not go on.
      engine();
      assert.deepEqual(pressed, ["hang_up"]);
    });

    it("gives up a call that never reached the voice server", () => {
      open(false);
      engine();
      link.disconnected();
      mock.timers.tick(CUT_OFF_MS);
      assert.deepEqual(pressed, ["hang_up"]);
    });

    it("keeps a connected call, and one that is back in time", () => {
      open(false);
      engine();
      store.setState({ callConnected: true });
      link.disconnected();
      mock.timers.tick(CUT_OFF_MS);
      store.setState({ callConnected: false });
      link.connected();
      link.disconnected();
      link.connected();
      mock.timers.tick(CUT_OFF_MS);
      assert.deepEqual(pressed, []);
      assert.deepEqual(notices, []);
    });
  });
});

describe("avatar window", () => {
  const run = () => link.receive({ type: "run", bot_id: "bot-a", settings: { reviewSeconds: 0, sendOnKeyword: true, sendKeyword: "over and out", volume: 0.5 }, state: {} });

  it("switches to the called bot, takes the caller's settings and runs the call", () => {
    open(true);
    run();
    assert.deepEqual(chosen, ["bot-a"]);
    assert.equal(store.getState().reviewSeconds, 0);
    assert.equal(store.getState().sendOnKeyword, true);
    assert.equal(store.getState().sendKeyword, "over and out");
    store.setState({ sendOnKeyword: false, sendKeyword: "send it" });
    assert.equal(store.getState().volume, 0.5);
    assert.equal(store.getState().startRequested, true);
    engine();
    assert.equal(last().type, "running");
    engine({ isMuted: true });
    assert.deepEqual(last(), { type: "state", state: { isMuted: true } });
    link.receive({ type: "command", name: "mute", value: false });
    assert.deepEqual(pressed, ["mute false"]);
  });

  it("reports a call that could not start", () => {
    open(true);
    run();
    store.getState().clearStartRequest();
    assert.deepEqual(types(), ["failed"]);
  });

  it("hangs up when it loses the server, since the browser takes over", () => {
    open(true);
    run();
    engine();
    link.disconnected();
    assert.deepEqual(pressed, ["hang_up"]);
  });

  it("stops a call that connects after it was told to stop", () => {
    open(true);
    run();
    engine({ inCall: false, isStarting: true });
    link.receive({ type: "stop" });
    assert.ok(!types().includes("failed"), "its microphone may still be opening");
    engine();
    assert.deepEqual(pressed, ["hang_up"]);
    store.getState().setControls(null);
    assert.equal(last().type, "failed");
  });

  it("never runs a call it was not given", () => {
    open(true);
    store.getState().requestStart("bot-a", START_FROM_CALL_WINDOW);
    engine();
    assert.deepEqual(pressed, ["hang_up"]);
    assert.ok(!types().includes("running"));
  });

  it("reports why its call dropped", () => {
    open(true);
    run();
    engine();
    store.setState({ callError: "Voice call disconnected" });
    store.getState().setControls(null);
    assert.deepEqual(last(), { type: "ended", message: "Voice call disconnected" });
  });
});

describe("attachments in the message box (TASK-3867)", () => {
  const sent = { type: "bawthub.attachments_sent" as const, keys: ["k"], unsent: [], rejected: [], user_message_id: "m", text: "hi" };

  it("a window showing the call reports its box through it and hears what went", () => {
    open(false);
    link.receive({ type: "call", bot_id: "bot-a", running: true, state: { callDuration: 1, callSession: "s1" } });
    const c = store.getState().controls!;
    assert.equal(c.callSession, "s1");
    const report = { key: "k", status: "uploading" as const };
    assert.equal(c.sendAttachment?.(report), true);
    assert.deepEqual(last(), { type: "command", name: "attachment", value: report });
    const heard: unknown[] = [];
    const off = onCallAttachmentEvent((e) => { heard.push(e); });
    frames = [];
    link.receive({ type: "attachments", event: sent });
    off();
    assert.deepEqual(heard, [sent]);
    assert.deepEqual(frames, []); // not echoed back
  });

  it("the window running the call passes both on", () => {
    open(false);
    const reports: unknown[] = [];
    const texts: unknown[] = [];
    engine({
      callSession: "s1",
      sendAttachment: (r) => { reports.push(r); return true; },
      sendText: (t, o) => { texts.push([t, o]); return true; },
    });
    link.receive({ type: "command", name: "attachment", value: { key: "k", status: "removed" } });
    assert.deepEqual(reports, [{ key: "k", status: "removed" }]);
    link.receive({ type: "command", name: "send_text", value: "typed", attachments: ["asset-1"], promptId: "p1" });
    link.receive({ type: "command", name: "send_text", value: "heard" });
    assert.deepEqual(texts, [["typed", { attachments: ["asset-1"], promptId: "p1" }], ["heard", { attachments: true, promptId: undefined }]]);
    assert.equal(settleTypedText("p1", "admitted"), true);
    assert.deepEqual(last(), { type: "typed", promptId: "p1", outcome: "admitted" });
    emitCallAttachmentEvent(sent);
    assert.deepEqual(last(), { type: "attachments", event: sent });
  });
});

describe("private conversations (TASK-4030)", () => {
  it("a call started from one, or taken into one, runs there in the avatar window", () => {
    open(false);
    const hide = showPrivateThread("bot-a", "private-1");
    store.getState().requestStart("bot-a");
    hide();
    assert.equal((last().settings as Frame).callThread, "private-1");
    link.receive({ type: "call", bot_id: "bot-a", running: false, state: {} });
    assert.equal(store.getState().callThread, "private-1");
    frames = [];
    store.setState({ callThread: "private-2" });
    assert.deepEqual(last(), { type: "settings", settings: { callThread: "private-2" } });
  });

  it("the avatar window speaks where it is told, and says where that is", () => {
    open(true);
    link.receive({ type: "run", bot_id: "bot-a", state: {}, settings: { callThread: "private-1" } });
    assert.equal(store.getState().callThread, "private-1");
    engine();
    assert.equal((last().state as Frame).callThread, "private-1");
    link.receive({ type: "settings", settings: { callThread: "private-2" } });
    assert.equal(store.getState().callThread, "private-2");
    assert.ok(frames.some((f) => f.type === "state" && (f.state as Frame).callThread === "private-2"));
  });

  it("a window showing another window's call follows it, not its own last call", () => {
    open(false);
    store.setState({ callThread: "old" });
    link.receive({ type: "call", bot_id: "bot-a", running: true, state: { callDuration: 1 } });
    assert.equal(store.getState().callThread, null);
    frames = [];
    link.receive({ type: "state", state: { callThread: "private-1" } });
    assert.equal(store.getState().callThread, "private-1");
    assert.deepEqual(frames, []);
  });
});

it("TASK-4094: the window running the call closed with words unsent; they go in the message box once", async () => {
  const KEY = DEVICE_PREF_KEYS.callUnsentWords;
  open(false);
  link.receive({ type: "call", bot_id: "bot-a", running: true, state: { callDuration: 5, conversationPhase: "listening", liveUserText: "buy milk" } });
  assert.equal(store.getState().liveUserText, "buy milk");
  writeDevicePreference(KEY, JSON.stringify({ bot: "bot-a", text: "buy milk" }));
  link.receive({ type: "idle" });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(getChatDraft("bot-a"), "buy milk");
  assert.equal(readDevicePreference(KEY), null);
});
