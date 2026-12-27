import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { endCallInThread, useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";
import { connectNativeShell } from "./NativeShellBridge";
import { resetShellInfoForTests } from "@/lib/nativeShell";
import { loadRoutePref, preferredRoute, speakerToggleTarget, useCallRoute } from "./callRoute";
import { phoneMicOn } from "./handsFree";
import { moveToPhoneCall } from "./phoneCallMode";
import { reportSpeechPlaying, resetSpeechActivityForTests } from "./speechActivity";

type Call = { method: string; options: unknown };

function fakeShell(t: TestContext, opts: { pending?: string | null; storage?: Record<string, string>; caps?: string[] } = {}) {
  const calls: Call[] = [];
  const listeners = new Map<string, (data: unknown) => void>();
  const storage = new Map(Object.entries(opts.storage ?? {}));
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      get localStorage() { return globalThis.localStorage; },
      Capacitor: {
        isNativePlatform: () => true,
        isPluginAvailable: () => true,
        nativePromise: async (_plugin: string, method: string, options: unknown) => {
          calls.push({ method, options });
          if (method === "info") {
            return { shellApi: 1, appVersion: "0.1.0", platform: "android", capabilities: opts.caps ?? ["call", "audioFocus", "assist", "autoplay"], callSupported: true };
          }
          if (method === "takePendingAction") return { action: opts.pending ?? null };
          return {};
        },
        addListener: (_plugin: string, event: string, cb: (data: unknown) => void) => {
          listeners.set(event, cb);
          return { remove: () => listeners.delete(event) };
        },
      },
    },
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) },
  });
  resetShellInfoForTests();
  resetSpeechActivityForTests();
  useVoiceCallControls.setState({ controls: null, startRequested: false, requestedBot: null });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else delete (globalThis as { window?: unknown }).window;
    if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
    resetShellInfoForTests();
    resetSpeechActivityForTests();
  });
  const emit = (event: string, data: unknown) => listeners.get(event)?.(data);
  const methods = () => calls.map((c) => c.method).filter((m) => m !== "info" && m !== "takePendingAction" && m !== "audioFocus");
  return { calls, emit, methods };
}

function controls(over: Partial<VoiceCallControls>): VoiceCallControls {
  return { inCall: false, botLabel: "Dash", isMuted: false, toggleCall: () => {}, setMuted: () => {} , ...over } as VoiceCallControls;
}

test("a web call becomes a phone call and ends with it", async (t) => {
  const shell = fakeShell(t);
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  useVoiceCallControls.setState({ controls: controls({ inCall: true }) });
  useVoiceCallControls.setState({ controls: controls({ inCall: true, isMuted: true }) });
  useVoiceCallControls.setState({ controls: controls({ inCall: false }) });
  await setImmediate();
  assert.deepEqual(shell.methods(), ["startCall", "endCall"]);
  assert.deepEqual(shell.calls.find((c) => c.method === "startCall")?.options, { label: "Dash", handsFree: false });
});

test("a hands-free call tells the phone to keep it on media", async (t) => {
  const shell = fakeShell(t);
  const stop = connectNativeShell();
  t.after(() => { stop(); useVoiceCallControls.setState({ handsFree: false }); });
  await setImmediate();
  useVoiceCallControls.setState({ handsFree: true, controls: controls({ inCall: true }) });
  await setImmediate();
  assert.deepEqual(shell.calls.find((c) => c.method === "startCall")?.options, { label: "Dash", handsFree: true });
});

test("hanging up from the car or notification ends the web call once", async (t) => {
  const shell = fakeShell(t);
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  let toggles = 0;
  const c = controls({ inCall: true, toggleCall: () => { toggles++; useVoiceCallControls.setState({ controls: controls({ inCall: false }) }); } });
  useVoiceCallControls.setState({ controls: c });
  shell.emit("hangupRequested", { source: "system" });
  await setImmediate();
  assert.equal(toggles, 1);
  // The phone call is already gone, so no second endCall goes back.
  assert.deepEqual(shell.methods(), ["startCall"]);
});

test("a phone call Android ends or refuses is not re-placed during the same web call", async (t) => {
  const shell = fakeShell(t);
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  useVoiceCallControls.setState({ controls: controls({ inCall: true }) });
  await setImmediate();
  shell.emit("callState", { state: "error", reason: "another call connecting" });
  shell.emit("callState", { state: "ended" });
  // The web call keeps changing state; none of it may place the call again.
  useVoiceCallControls.setState({ controls: controls({ inCall: true, isMuted: true }) });
  useVoiceCallControls.setState({ controls: controls({ inCall: true }) });
  await setImmediate();
  assert.deepEqual(shell.methods(), ["startCall"]);
  // The next web call gets its phone call again.
  useVoiceCallControls.setState({ controls: controls({ inCall: false }) });
  useVoiceCallControls.setState({ controls: controls({ inCall: true }) });
  await setImmediate();
  assert.deepEqual(shell.methods(), ["startCall", "startCall"]);
});

test("a hands-free call Android refuses in the background ends the web call", async (t) => {
  const shell = fakeShell(t);
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  let toggles = 0;
  useVoiceCallControls.setState({ controls: controls({ inCall: true, toggleCall: () => { toggles++; useVoiceCallControls.setState({ controls: controls({ inCall: false }) }); } }) });
  await setImmediate();
  shell.emit("callState", { state: "error", reason: "handsfree_background" });
  await setImmediate();
  assert.equal(toggles, 1);
});

test("only a mute change on the phone mutes the web call", async (t) => {
  const shell = fakeShell(t);
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  const set: boolean[] = [];
  useVoiceCallControls.setState({ controls: controls({ inCall: true, setMuted: (v) => set.push(v) }) });
  shell.emit("muted", { muted: true }); // starting state, ignored
  shell.emit("muted", { muted: false });
  assert.deepEqual(set, []); // already unmuted
  shell.emit("muted", { muted: true });
  assert.deepEqual(set, [true]);
});

test("the assistant button calls the configured bot, launched or live", async (t) => {
  fakeShell(t, { pending: "assist", storage: { "bawthub.shell.assistantBot": "dash" } });
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  await setImmediate();
  assert.equal(useVoiceCallControls.getState().startRequested, true);
  assert.equal(useVoiceCallControls.getState().requestedBot, "dash");
});

test("a live assist action with no bot set calls the last-used bot", async (t) => {
  const shell = fakeShell(t);
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  assert.equal(useVoiceCallControls.getState().startRequested, false);
  shell.emit("action", { action: "assist" });
  assert.equal(useVoiceCallControls.getState().startRequested, true);
  assert.equal(useVoiceCallControls.getState().requestedBot, null);
});

test("the sheet's call button calls the bot it was talking to, in that bot's chat", async (t) => {
  const shell = fakeShell(t, { storage: { "bawthub.shell.assistantBot": "dash" } });
  t.after(() => useVoiceCallControls.setState({ panes: [] }));
  const opened: string[] = [];
  const stop = connectNativeShell({ navigate: (path) => opened.push(path) });
  t.after(stop);
  await setImmediate();
  shell.emit("action", { action: "assist", bot: "helper" });
  assert.equal(useVoiceCallControls.getState().requestedBot, "helper");
  assert.deepEqual(opened, ["/chat/helper"]);
  useVoiceCallControls.setState({ panes: ["helper"] });
  shell.emit("action", { action: "assist", bot: "helper" });
  shell.emit("action", { action: "assist" });
  assert.deepEqual(opened, ["/chat/helper"], "its chat is on screen already, or no bot was named");
});

test("a muted native call goes on muted in the app, and only that call", async (t) => {
  const shell = fakeShell(t);
  t.after(() => useVoiceCallControls.setState({ resume: null }));
  const stop = connectNativeShell({ navigate: () => {} });
  t.after(stop);
  await setImmediate();
  shell.emit("action", { action: "assist", bot: "helper", muted: false });
  assert.equal(useVoiceCallControls.getState().resume, null);
  // A start already under way, or a running call, isn't this one.
  shell.emit("action", { action: "assist", bot: "helper", muted: true });
  assert.equal(useVoiceCallControls.getState().resume, null);
  useVoiceCallControls.setState({ startRequested: false, controls: controls({ inCall: true }) });
  shell.emit("action", { action: "assist", bot: "helper", muted: true });
  assert.equal(useVoiceCallControls.getState().resume, null);
  useVoiceCallControls.setState({ startRequested: false, controls: null });
  shell.emit("action", { action: "assist", bot: "helper", muted: true });
  assert.deepEqual(useVoiceCallControls.getState().resume, { seconds: 0, muted: true, paused: false });
  assert.equal(useVoiceCallControls.getState().startRequested, true);
});

test("a tapped notification opens its chat, and only a path in this app", async (t) => {
  const shell = fakeShell(t);
  const opened: string[] = [];
  const stop = connectNativeShell({ navigate: (path) => opened.push(path) });
  t.after(stop);
  await setImmediate();
  for (const url of ["/chat/helper?message=1", "https://example.test/", "//example.test/x", "/\\example.test", "", undefined]) {
    shell.emit("action", { action: "open", url });
  }
  assert.deepEqual(opened, ["/chat/helper?message=1"]);
  assert.equal(useVoiceCallControls.getState().startRequested, false);
});

test("music pauses while a reply plays outside a call, not during one", async (t) => {
  const shell = fakeShell(t);
  const stop = connectNativeShell();
  await setImmediate();
  reportSpeechPlaying("a", true);
  reportSpeechPlaying("b", true);
  reportSpeechPlaying("a", false);
  reportSpeechPlaying("b", false);
  useVoiceCallControls.setState({ controls: controls({ inCall: true }) });
  reportSpeechPlaying("a", true);
  await setImmediate();
  assert.deepEqual(
    shell.calls.filter((c) => c.method === "audioFocus").map((c) => (c.options as { mode: string }).mode),
    ["release", "pause", "release"],
  );
  reportSpeechPlaying("a", false);
  stop();
});

test("a fresh page releases focus a reloaded page left held (TASK-3330)", async (t) => {
  const shell = fakeShell(t);
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  assert.deepEqual(
    shell.calls.filter((c) => c.method === "audioFocus").map((c) => (c.options as { mode: string }).mode),
    ["release"],
  );
});

test("does nothing in a browser", (t) => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else delete (globalThis as { window?: unknown }).window;
  });
  const stop = connectNativeShell();
  assert.equal(typeof stop, "function");
  stop();
});

test("the phone call's routes reach the speaker toggle and clear when it ends", async (t) => {
  const shell = fakeShell(t);
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  const earpiece = { id: "1", name: "Earpiece", type: "earpiece" };
  const speaker = { id: "2", name: "Speaker", type: "speaker" };
  shell.emit("routes", { available: [earpiece, speaker] });
  shell.emit("route", { current: speaker });
  assert.deepEqual(useCallRoute.getState().current, speaker);
  assert.deepEqual(speakerToggleTarget(useCallRoute.getState().current, useCallRoute.getState().available), earpiece);
  shell.emit("callState", { state: "ended" });
  assert.equal(useCallRoute.getState().current, null);
  assert.deepEqual(useCallRoute.getState().available, []);
});

test("the speaker toggle goes to the speaker, and back to the most private device", () => {
  const ear = { id: "e", name: "Earpiece", type: "earpiece" as const };
  const spk = { id: "s", name: "Speaker", type: "speaker" as const };
  const bt = { id: "b", name: "Buds", type: "bluetooth" as const };
  assert.equal(speakerToggleTarget(ear, [ear, spk]), spk);
  assert.equal(speakerToggleTarget(bt, [ear, spk, bt]), spk);
  assert.equal(speakerToggleTarget(spk, [ear, spk, bt]), bt);
  assert.equal(speakerToggleTarget(spk, [ear, spk]), ear);
  assert.equal(speakerToggleTarget(null, [ear]), null); // no speaker: no button
  assert.equal(speakerToggleTarget(spk, [spk]), null); // nowhere else to go
});

test("each new call starts on the route last chosen, once, unless a headset is connected", async (t) => {
  const shell = fakeShell(t, { storage: { "bawthub.shell.callRoute": "earpiece" } });
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  const earpiece = { id: "1", name: "Earpiece", type: "earpiece" };
  const speaker = { id: "2", name: "Speaker", type: "speaker" };
  const selected = () => shell.calls.filter((c) => c.method === "selectRoute").map((c) => c.options);
  shell.emit("route", { current: speaker }); // routes not known yet: wait
  shell.emit("routes", { available: [earpiece, speaker] });
  shell.emit("route", { current: earpiece });
  assert.deepEqual(selected(), [{ id: "1" }]);
  shell.emit("callState", { state: "ended" });
  // Next call, Buds connected: they win.
  shell.emit("routes", { available: [earpiece, speaker, { id: "3", name: "Buds", type: "bluetooth" }] });
  shell.emit("route", { current: speaker });
  assert.deepEqual(selected(), [{ id: "1" }]);
});

test("an app that takes the saved route at the start is never moved again (TASK-4142)", async (t) => {
  const shell = fakeShell(t, { storage: { "bawthub.shell.callRoute": "earpiece" }, caps: ["call", "startRoute"] });
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  useVoiceCallControls.setState({ controls: controls({ inCall: true }) });
  const earpiece = { id: "1", name: "Earpiece", type: "earpiece" };
  shell.emit("routes", { available: [earpiece, { id: "2", name: "Speaker", type: "speaker" }] });
  shell.emit("route", { current: earpiece });
  await setImmediate();
  assert.deepEqual(shell.calls.find((c) => c.method === "startCall")?.options, { label: "Dash", handsFree: false, route: "earpiece" });
  assert.equal(shell.calls.some((c) => c.method === "selectRoute"), false);
});

test("picking the earpiece in a hands-free call calls again as a phone call, the same way (TASK-4142)", async (t) => {
  const shell = fakeShell(t, { storage: { "bawthub.shell.phoneMic": "on" } });
  let hungUp = 0;
  const store = useVoiceCallControls;
  const toggleCall = () => { hungUp++; store.setState({ handsFree: false }); store.getState().setControls(null); };
  const start = () => {
    store.setState({ handsFree: true, callThread: "private-1" });
    store.getState().setControls(controls({ inCall: true, callBot: "helper", callDuration: 42, isMuted: true, isPaused: false, toggleCall }));
  };
  const shown = () => { const c = store.getState().controls; return c && [c.callBot, c.inCall, c.isStarting]; };
  t.after(() => { store.getState().clearStartRequest(); store.getState().setControls(null); store.setState({ handsFree: false, callThread: null, requestedBot: null }); });
  start();
  const moved = moveToPhoneCall("earpiece");
  await setImmediate();
  assert.equal(hungUp, 1);
  assert.equal(store.getState().startRequested, false); // the phone is still closing the first call
  assert.deepEqual(shown(), ["helper", false, true], "shows as connecting, not as no call");
  shell.emit("callState", { state: "ended" });
  await moved;
  const s = store.getState();
  assert.deepEqual([s.startRequested, s.requestedBot, s.callThread], [true, "helper", "private-1"]);
  assert.deepEqual(s.resume, { seconds: 42, muted: true, paused: false });
  assert.equal(phoneMicOn({ platform: "android" }), false);
  assert.equal(loadRoutePref(), "earpiece");
  s.setControls(controls({ inCall: false })); // the new call's engine mounts
  assert.deepEqual(shown(), ["helper", false, true]);
  // It couldn't start: no call is shown, and the next one starts afresh.
  s.clearStartRequest();
  assert.equal(shown(), null);
  assert.equal(store.getState().resume, null);

  // The private conversation ends while the call is moving: it isn't called again.
  start();
  const dropped = moveToPhoneCall("speaker");
  assert.equal(endCallInThread("private-1"), true);
  shell.emit("callState", { state: "ended" });
  await dropped;
  assert.deepEqual([store.getState().startRequested, shown()], [false, null]);
});

test("the saved route choice", () => {
  const ear = { id: "e", name: "Earpiece", type: "earpiece" as const };
  const spk = { id: "s", name: "Speaker", type: "speaker" as const };
  const wired = { id: "w", name: "Headset", type: "wired" as const };
  assert.equal(preferredRoute("speaker", ear, [ear, spk]), spk);
  assert.equal(preferredRoute("earpiece", ear, [ear, spk]), ear); // selected anyway, as the caller's pick
  assert.equal(preferredRoute("earpiece", spk, [ear, spk, wired]), null);
  assert.equal(preferredRoute(null, spk, [ear, spk]), null);
});

test("the call notification shows the call state (Listening, Thinking, Talking, Paused, Muted), and its Mute button mutes the web call", async (t) => {
  const shell = fakeShell(t, { caps: ["call", "callStatus"] });
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  const muteCalls: boolean[] = [];
  const live = (over: Partial<VoiceCallControls>) => useVoiceCallControls.setState({
    controls: controls({ inCall: true, conversationPhase: "listening", setMuted: (v) => muteCalls.push(v), ...over }),
  });
  live({});
  live({ conversationPhase: "waiting_llm" });
  live({ conversationPhase: "speaking_tts" });
  live({ isPaused: true });
  live({ conversationPhase: "speaking_tts", isMuted: true });
  const statuses = () => shell.calls.filter((c) => c.method === "callStatus").map((c) => c.options);
  const label = "Dash";
  assert.deepEqual(statuses(), [
    { status: "Listening", muted: false, label }, { status: "Thinking", muted: false, label }, { status: "Talking", muted: false, label },
    { status: "Paused", muted: false, label }, { status: "Muted", muted: true, label },
  ]);

  shell.emit("muteRequested", { muted: false, source: "notification" });
  assert.deepEqual(muteCalls, [false]);
  // A tap that matches the current state only redraws the notification.
  shell.emit("muteRequested", { muted: true, source: "notification" });
  assert.deepEqual(muteCalls, [false]);
  assert.equal(statuses().length, 6);

  useVoiceCallControls.setState({ controls: controls({ inCall: false }) });
  shell.emit("muteRequested", { muted: true });
  assert.deepEqual(muteCalls, [false], "no call, no mute");
});

test("a call that goes to another bot keeps its phone call and shows the new name", async (t) => {
  const shell = fakeShell(t, { caps: ["call", "callStatus"] });
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  const live = (botLabel: string) => useVoiceCallControls.setState({ controls: controls({ inCall: true, conversationPhase: "listening", botLabel }) });
  live("Ada");
  live("Ben");
  live("Ben");
  assert.deepEqual(shell.calls.filter((c) => c.method === "startCall").length, 1);
  assert.deepEqual(shell.calls.filter((c) => c.method === "callStatus").map((c) => c.options), [
    { status: "Listening", muted: false, label: "Ada" }, { status: "Listening", muted: false, label: "Ben" },
  ]);
});

test("an older app without the call notification gets no status calls", async (t) => {
  const shell = fakeShell(t);
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  useVoiceCallControls.setState({ controls: controls({ inCall: true, isMuted: true }) });
  assert.deepEqual(shell.methods(), ["startCall"]);
});
