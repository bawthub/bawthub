/** TASK-4539: End answers the first tap at once, and no further tap meant for it calls back. */
import "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { afterEach, beforeEach, mock } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { forgetRefusal, useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { pickOverlayBot } from "../avatar/overlayBotPick";
import ComposerCallButton from "./ComposerCallButton";
import { useCallLight } from "./callLight";

// No frames, as in a tab in the background.
Object.assign(globalThis, { requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} });
Object.defineProperty(document, "hidden", { configurable: true, value: true });

const BOT = "sample-bot";
const store = useVoiceCallControls;
let done: string[] = [];
/** What the engine does when told to hang up. */
let hangUp: () => void;
let host: HTMLElement;
let root: Root;

const controls = (over: Partial<VoiceCallControls> = {}) => ({
  inCall: true, isStarting: false, botLabel: "Sample", callDuration: 65, isMuted: false, isPaused: false, conversationPhase: "speaking_tts",
  callBot: BOT, micLevel: () => 0, voices: [], setMuted() {}, silence() { done.push("silent"); }, hangUp() { done.push("hung up"); hangUp(); }, ...over,
}) as unknown as VoiceCallControls;

function Light() { return <i data-testid="light">{useCallLight(BOT)?.placeholder}</i>; }

beforeEach(async () => {
  done = [];
  hangUp = () => store.getState().setControls(null);
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  store.setState({ controls: null, localControls: null, remoteControls: null, startRequested: false, requestedBot: null, movingCall: null, ending: null, hangUpFailed: false, liveUserText: "", pendingSubmit: null });
  useNotificationStore.getState().clear();
  store.getState().setControls(controls());
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  await act(async () => root.render(<QueryClientProvider client={qc}><ComposerCallButton botId={BOT} /><Light /></QueryClientProvider>));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); mock.timers.reset(); });

const button = () => host.querySelector<HTMLButtonElement>("[data-testid=call-end]") ?? host.querySelector<HTMLButtonElement>("button")!;
const mute = () => host.querySelector<HTMLButtonElement>("[data-testid=call-mute]")!;
const light = () => host.querySelector("[data-testid=light]")!.textContent;
/** A tap on whatever is where End was. */
const tap = () => act(async () => button().click());
const wait = (ms: number) => act(async () => mock.timers.tick(ms));
const called = () => store.getState().startRequested;

test("the tap shows as ending and silences the call before any of the hanging up", async () => {
  await tap();
  assert.deepEqual(done, ["silent"]);
  assert.equal(button().textContent, "Ending");
  assert.equal(button().disabled, true);
  assert.equal(light(), "Ending the call…");
  await wait(100);
  assert.deepEqual(done, ["silent", "hung up"]);
  assert.equal(button().textContent, "Ended");
});

test("fast double and triple taps hang up once and never call back; a later tap does", async () => {
  await tap();
  for (const ms of [40, 60, 300, 700, 300]) {
    await wait(ms);
    await tap();
    assert.equal(called(), false);
  }
  assert.deepEqual(done, ["silent", "hung up"]);
  await wait(100); // 1.5 s after the first tap, whatever came after it
  assert.equal(button().getAttribute("aria-label"), "Start voice call");
  await tap();
  assert.equal(button().getAttribute("aria-label"), "Starting call…", "the call button answers at once too");
  await wait(100);
  assert.equal(called(), true);
});

test("a bot picked on the avatar page straight after the call button waits for the call", async () => {
  await act(async () => store.getState().setControls(null));
  await wait(1600); // End's place is free again
  await tap();
  assert.equal(button().getAttribute("aria-label"), "Starting call…");
  assert.equal(called(), false, "the press is still waiting to be drawn");
  const shown: string[] = [];
  await act(async () => pickOverlayBot("other-bot", (bot) => { shown.push(bot); }));
  assert.deepEqual(shown, []);
  assert.deepEqual(store.getState().switchRefused, { bot: "other-bot", reason: "connecting" });
  await wait(100);
  assert.deepEqual([called(), store.getState().requestedBot, store.getState().startPressed], [true, BOT, false]);
  forgetRefusal(); // its timer is this test's
});

test("a call that ends by itself keeps End's place too, so a tap meant for it can't call", async () => {
  await act(async () => store.getState().setControls(null));
  assert.equal(button().textContent, "Ended");
  await wait(1400);
  await tap();
  assert.equal(called(), false);
  await wait(100);
  assert.equal(store.getState().ending, null);
});

test("a slow hang-up blocks taps until it is over", async () => {
  hangUp = () => { setTimeout(() => store.getState().setControls(null), 3000); };
  await tap();
  await wait(100);
  await wait(1900);
  await tap();
  assert.equal(button().textContent, "Ending");
  await wait(1100);
  assert.equal(button().textContent, "Ended");
  await tap();
  await wait(400);
  assert.equal(called(), false);
  assert.equal(store.getState().ending, null);
});

test("a hang-up that fails is tried again, then said, and End works again", async (t) => {
  hangUp = () => { throw new Error("no"); };
  t.mock.method(console, "warn", () => {});
  await tap();
  await wait(100);
  await wait(1400);
  assert.deepEqual(done, ["silent", "hung up", "hung up"]);
  await wait(3500);
  assert.match(JSON.stringify(useNotificationStore.getState()), /didn't hang up/);
  assert.equal(button().disabled, false);
  assert.equal(light(), "Mic off. Tap End to retry.");
  assert.equal(mute().disabled, true);
  assert.equal(mute().getAttribute("aria-label"), "Mic off");
  assert.ok(host.querySelector("[data-testid=call-mini-meter]") === null, "no mic level");
  hangUp = () => store.getState().setControls(null);
  await tap();
  await wait(100);
  assert.equal(button().textContent, "Ended");
});

test("a failed hang-up is forgotten once the call drops, so the next call listens", async (t) => {
  hangUp = () => { throw new Error("no"); };
  t.mock.method(console, "warn", () => {});
  await tap();
  await wait(100);
  await wait(5000);
  assert.equal(store.getState().hangUpFailed, true);
  await act(async () => store.getState().setControls(null));
  assert.equal(light(), "Call ended");
  await wait(1500);
  await act(async () => store.getState().setControls(controls({ conversationPhase: "listening" })));
  assert.equal(light(), "Listening. Talk or type…");
  assert.equal(mute().disabled, false);
});

test("a hang-up another window fails to do doesn't say the mic is off", async () => {
  hangUp = () => {};
  await act(async () => store.getState().setControls(controls({ silence: undefined, conversationPhase: "listening" })));
  await tap();
  await wait(100);
  await wait(5000);
  assert.equal(button().disabled, false);
  assert.equal(light(), "Listening. Talk or type…");
});

for (const [how, silence] of [["a retry", () => {}], ["a late hang-up", () => {}], ["a late hang-up in another window", undefined]] as const) {
  test(`the "didn't hang up" notice goes when ${how} ends the call, and only that notice`, async () => {
    const notices = () => useNotificationStore.getState().notifications.map((n) => n.message);
    const failed = "The call didn't hang up. Tap End to try again.";
    hangUp = () => {};
    await act(async () => store.getState().setControls(controls({ silence })));
    useNotificationStore.getState().notify("Unrelated", { tone: "error", source: "voice" });
    await tap();
    await wait(100);
    await wait(5000);
    assert.deepEqual(notices().sort(), [failed, "Unrelated"]);
    if (how === "a retry") {
      hangUp = () => store.getState().setControls(null);
      await tap();
      await wait(100);
    } else await act(async () => store.getState().setControls(null));
    assert.deepEqual(notices(), ["Unrelated"]);
  });
}

test("a call that starts by itself, or moves to a phone call, isn't held up", async () => {
  await tap();
  await wait(100);
  await act(async () => store.getState().requestStart(BOT, "assist-event"));
  assert.equal(store.getState().ending, null);
  await act(async () => { store.getState().clearStartRequest(); store.getState().setControls(controls()); });
  await act(async () => { store.setState({ movingCall: store.getState().controls }); store.getState().setControls(null); });
  assert.equal(store.getState().ending, null);
});
