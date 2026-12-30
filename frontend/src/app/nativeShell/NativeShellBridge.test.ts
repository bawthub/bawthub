import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { endCallInThread, useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";
import { connectNativeShell } from "./NativeShellBridge";
import { resetShellInfoForTests } from "@/lib/nativeShell";
import { loadRoutePref, preferredRoute, speakerToggleTarget, useCallRoute } from "./callRoute";
import { dropPhoneCall, placePhoneCall } from "./phoneCall";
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
  const page = new EventTarget();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      addEventListener: page.addEventListener.bind(page),
      removeEventListener: page.removeEventListener.bind(page),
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
  return { calls, emit, methods, page };
}

function controls(over: Partial<VoiceCallControls>): VoiceCallControls {
  return { inCall: false, botLabel: "Dash", isMuted: false, hangUp: () => {}, setMuted: () => {} , ...over } as VoiceCallControls;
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

test("TASK-4539: a phone call that doesn't end is asked again, then said", async (t) => {
  fakeShell(t);
  const calls: string[] = [];
  let answers = [false, true];
  const { stopInApp } = await import("./phoneCall");
  const said = () => JSON.stringify(useNotificationStore.getState()).includes("Still on");
  t.after(() => useNotificationStore.getState().clear());
  (window as unknown as { Capacitor: { nativePromise: unknown } }).Capacitor.nativePromise = async (_: string, method: string) => {
    calls.push(method);
    if (!answers.shift()) throw new Error("no");
  };
  await stopInApp("endCall", "Still on");
  assert.deepEqual(calls, ["endCall", "endCall"]);
  assert.equal(said(), false);
  answers = [false, false];
  await stopInApp("endCall", "Still on");
  await setImmediate();
  assert.equal(said(), true);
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
  const c = controls({ inCall: true, hangUp: () => { toggles++; useVoiceCallControls.setState({ controls: controls({ inCall: false }) }); } });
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
  useVoiceCallControls.setState({ controls: controls({ inCall: true, hangUp: () => { toggles++; useVoiceCallControls.setState({ controls: controls({ inCall: false }) }); } }) });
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
  const hangUp = () => { hungUp++; store.setState({ handsFree: false }); store.getState().setControls(null); };
  const start = () => {
    store.setState({ handsFree: true, callThread: "private-1" });
    store.getState().setControls(controls({ inCall: true, callBot: "helper", callDuration: 42, isMuted: true, isPaused: false, hangUp }));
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
  assert.deepEqual(s.resume, { seconds: 42, muted: true, paused: false, narrator: null });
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

const IPHONE = ["call", "handsFree", "callStatus", "systemCall", "speechOut"];
const EAR = { id: "earpiece", name: "Earpiece", type: "earpiece" };
const SPK = { id: "speaker", name: "Speaker", type: "speaker" };

test("an iPhone call places its phone call before the mic, once, and leaves a speaker it is already on (TASK-4506)", async (t) => {
  const shell = fakeShell(t, { caps: IPHONE, storage: { "bawthub.shell.callRoute": "speaker" } });
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  useVoiceCallControls.setState({ controls: controls({ isStarting: true }) });
  assert.deepEqual(shell.methods(), []);
  const placed = placePhoneCall(() => assert.fail("nobody hung up"));
  await setImmediate();
  shell.emit("routes", { available: [EAR, SPK] });
  shell.emit("route", { current: SPK });
  await placed;
  assert.deepEqual(shell.methods(), ["startCall"], "no speaker move, and no status while it connects");
  assert.deepEqual(shell.calls.find((c) => c.method === "startCall")?.options, { label: "Dash", handsFree: true, route: "speaker" });
  useVoiceCallControls.setState({ controls: controls({ inCall: true, conversationPhase: "listening" }) });
  dropPhoneCall(); // the call is on: too late to drop it
  assert.deepEqual(shell.methods(), ["startCall", "callStatus"]);
  useVoiceCallControls.setState({ controls: controls({}) });
  assert.deepEqual(shell.methods(), ["startCall", "callStatus", "endCall"]);
});

test("an iPhone call saved to the earpiece moves there before the mic opens", async (t) => {
  const shell = fakeShell(t, { caps: IPHONE, storage: { "bawthub.shell.callRoute": "earpiece" } });
  const stop = connectNativeShell();
  t.after(() => { dropPhoneCall(); stop(); });
  await setImmediate();
  const placed = placePhoneCall(() => {});
  await setImmediate();
  shell.emit("routes", { available: [EAR, SPK] });
  shell.emit("route", { current: SPK });
  await placed;
  assert.deepEqual(shell.methods(), ["startCall", "selectRoute"]);
});

test("an iPhone call's mic doesn't wait for iOS to put the phone call on, unless an older app still has to move to the earpiece (TASK-4537)", async (t) => {
  for (const [caps, waits] of [[IPHONE, true], [[...IPHONE, "startRoute"], false]] as const) {
    const shell = fakeShell(t, { caps: [...caps], storage: { "bawthub.shell.callRoute": "earpiece" } });
    const cap = (globalThis as unknown as { window: { Capacitor: { nativePromise: (p: string, m: string, o: unknown) => Promise<unknown> } } }).window.Capacitor;
    const answer = cap.nativePromise;
    const ios = Promise.withResolvers<void>();
    cap.nativePromise = async (plugin, method, options) => {
      const reply = await answer(plugin, method, options);
      if (method === "startCall") await ios.promise;
      return reply;
    };
    const stop = connectNativeShell();
    await setImmediate();
    let ready = false;
    const placed = placePhoneCall(() => {}).then(() => { ready = true; });
    await setImmediate();
    assert.deepEqual(shell.methods(), ["startCall"]);
    assert.equal(ready, !waits);
    ios.resolve();
    await placed;
    dropPhoneCall();
    stop();
    resetShellInfoForTests();
  }
});

test("a call that fails to start, or is hung up on the phone first, leaves no phone call", async (t) => {
  const shell = fakeShell(t, { caps: IPHONE });
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  useVoiceCallControls.setState({ controls: controls({ isStarting: true }) });
  await placePhoneCall(() => {});
  dropPhoneCall();
  assert.deepEqual(shell.methods(), ["startCall", "endCall"]);
  let hungUp = 0;
  await placePhoneCall(() => { hungUp++; });
  shell.emit("hangupRequested", { source: "system" });
  dropPhoneCall();
  assert.equal(hungUp, 1);
  assert.deepEqual(shell.methods(), ["startCall", "endCall", "startCall"], "the phone already ended it");
});

test("other apps place their phone call once the call is on, as before", async (t) => {
  const shell = fakeShell(t, { caps: ["call", "handsFree"] });
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  await placePhoneCall(() => {});
  assert.deepEqual(shell.methods(), []);
});

test("calling back before the phone let go of the last call keeps the new phone call, and hanging up ends it (TASK-4536)", async (t) => {
  const shell = fakeShell(t, { caps: IPHONE });
  const ending = Promise.withResolvers<void>();
  const cap = (globalThis as unknown as { window: { Capacitor: { nativePromise: (p: string, m: string, o: unknown) => Promise<unknown> } } }).window.Capacitor;
  const answer = cap.nativePromise;
  cap.nativePromise = async (plugin, method, options) => {
    const reply = await answer(plugin, method, options);
    if (method === "endCall") await ending.promise;
    return reply;
  };
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  useVoiceCallControls.setState({ controls: controls({ isStarting: true }) });
  await placePhoneCall(() => {});
  useVoiceCallControls.setState({ controls: controls({ inCall: true, conversationPhase: "listening" }) });
  useVoiceCallControls.setState({ controls: controls({}) });
  // Called back at once; the iPhone takes most of a second to end the last one.
  const placed = placePhoneCall(() => assert.fail("nobody hung up"));
  await setImmediate();
  shell.emit("callState", { state: "ended" });
  ending.resolve();
  await placed;
  useVoiceCallControls.setState({ controls: controls({ inCall: true, conversationPhase: "listening" }) });
  useVoiceCallControls.setState({ controls: controls({}) });
  assert.deepEqual(shell.methods().filter((m) => m !== "callStatus"), ["startCall", "endCall", "startCall", "endCall"]);
});

test("a call given up while the last one is still ending places no phone call, and an app that never answers fails the start", async (t) => {
  const shell = fakeShell(t, { caps: IPHONE });
  const cap = (globalThis as unknown as { window: { Capacitor: { nativePromise: (p: string, m: string, o: unknown) => Promise<unknown> } } }).window.Capacitor;
  const answer = cap.nativePromise;
  let frozen: Promise<void> | null = null;
  cap.nativePromise = async (plugin, method, options) => {
    const reply = await answer(plugin, method, options);
    if (method === "startCall" || method === "endCall") await frozen;
    return reply;
  };
  const stop = connectNativeShell();
  t.after(stop);
  await setImmediate();
  await placePhoneCall(() => {});
  const ending = Promise.withResolvers<void>();
  frozen = ending.promise;
  dropPhoneCall();
  const placed = placePhoneCall(() => {});
  dropPhoneCall();
  ending.resolve();
  await (await placed).on;
  assert.deepEqual(shell.methods(), ["startCall", "endCall"]);
  frozen = new Promise(() => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stuck = assert.rejects(placePhoneCall(() => {}).then(({ on }) => on), /stopped responding/);
  await setImmediate();
  t.mock.timers.tick(10_000);
  await stuck;
});

test("the phone hears which chats are on screen, and when an approval is decided", async (t) => {
  const shell = fakeShell(t, { caps: ["push", "pushSeen"] });
  const sent = (method: string) => shell.calls.filter((c) => c.method === method).map((c) => c.options);
  const leaveFirst = useVoiceCallControls.getState().registerPane("sample");
  t.after(() => useVoiceCallControls.setState({ panes: [] }));
  t.after(connectNativeShell());
  await setImmediate();
  const leaveSecond = useVoiceCallControls.getState().registerPane("second");
  // Anything else that changes in the store says nothing new.
  useVoiceCallControls.setState({ startRequested: false });
  leaveSecond();
  leaveFirst();
  assert.deepEqual(sent("pushSeen"), [{ bots: ["sample"] }, { bots: ["sample", "second"] }, { bots: ["sample"] }, { bots: [] }]);

  shell.page.dispatchEvent(new CustomEvent("app:approval-resolved", { detail: { bot_id: "sample", request_id: "a1", status: "denied" } }));
  assert.deepEqual(sent("pushDecided"), [{ approval: "a1" }]);
});

test("an app without it is told nothing about chats on screen", async (t) => {
  const shell = fakeShell(t, { caps: ["push"] });
  t.after(() => useVoiceCallControls.setState({ panes: [] }));
  t.after(connectNativeShell());
  await setImmediate();
  useVoiceCallControls.getState().registerPane("sample");
  assert.equal(shell.calls.some((c) => c.method === "pushSeen"), false);
});
