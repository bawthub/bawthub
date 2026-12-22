import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { routeTypedTextToCall, START_FROM_CALL_WINDOW, useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";
import { createCallWindowLink, CUT_OFF_MS, type CallWindowLink, type Frame } from "./callWindowLink";

const store = useVoiceCallControls;
const fresh = store.getState();

const VOICES: VoiceCallControls["voices"] = [];

let frames: Frame[] = [];
let chosen: string[] = [];
let notices: string[] = [];
let pressed: string[] = [];
let link: CallWindowLink;

function open(avatar: boolean) {
  link = createCallWindowLink({
    avatar,
    send: (frame) => { frames.push(frame); },
    chooseBot: (bot) => { chosen.push(bot); },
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
    toggleCall: press("hang_up"), setMuted: (v) => { pressed.push(`mute ${v}`); }, setPaused: () => {},
    sendNow: press("send_now"), sendText: press("send_text"), cancelPending: press("cancel"),
    stopTalking: press("stop_talking"), micLevel: () => 0, setVoice: () => {},
    ...patch,
  });
}

const types = () => frames.map((f) => f.type);
const last = () => frames.at(-1)!;

beforeEach(() => {
  frames = []; chosen = []; notices = []; pressed = [];
  store.setState(fresh, true);
});
afterEach(() => link.dispose());

describe("browser window", () => {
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
    link.receive({ type: "call", bot_id: "bot-a", running: true, state: { callDuration: 3, conversationPhase: "speaking_tts", botReply: "Hello" } });
    const controls = store.getState().controls!;
    assert.equal(controls.inCall, true);
    assert.equal(controls.callDuration, 3);
    assert.equal(store.getState().botReply, "Hello");
    controls.setMuted(true);
    assert.deepEqual(last(), { type: "command", name: "mute", value: true });
    assert.equal(controls.stopTalking(), true);
    controls.toggleCall();
    assert.equal(last().name, "hang_up");
    link.receive({ type: "idle" });
    assert.equal(store.getState().controls, null);
    assert.equal(store.getState().botReply, "");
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
    link.receive({ type: "typed", admitted: false });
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
    assert.deepEqual(s.resume, { seconds: 61, muted: true, paused: false });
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
  const run = () => link.receive({ type: "run", bot_id: "bot-a", settings: { reviewSeconds: 0, volume: 0.5 }, state: {} });

  it("switches to the called bot, takes the caller's settings and runs the call", () => {
    open(true);
    run();
    assert.deepEqual(chosen, ["bot-a"]);
    assert.equal(store.getState().reviewSeconds, 0);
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
