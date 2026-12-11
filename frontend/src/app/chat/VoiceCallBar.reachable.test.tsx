import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";

// TASK-2615: mount the real call bar and prove hang-up is recovered when a
// bar is covered, after mount, handoff, pane resize and viewport resize.
// Frames and observers are driven by hand: no timed waits.
const window = new Window({ url: "http://localhost/chat", width: 390, height: 844 });
const frames: (() => void)[] = [];
type Observed = { cb: () => void; targets: unknown[]; live: boolean };
const resizeObservers: Observed[] = [];
const mutationObservers: Observed[] = [];
class FakeResizeObserver {
  o: Observed;
  constructor(cb: () => void) { this.o = { cb, targets: [], live: true }; resizeObservers.push(this.o); }
  observe(t: unknown) { this.o.targets.push(t); }
  disconnect() { this.o.live = false; }
}
class FakeMutationObserver {
  o: Observed;
  constructor(cb: () => void) { this.o = { cb, targets: [], live: true }; mutationObservers.push(this.o); }
  observe(t: unknown) { this.o.targets.push(t); }
  disconnect() { this.o.live = false; }
}
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  requestAnimationFrame: { configurable: true, value: (cb: () => void) => frames.push(cb) },
  cancelAnimationFrame: { configurable: true, value: () => {} },
  ResizeObserver: { configurable: true, value: FakeResizeObserver },
  MutationObserver: { configurable: true, value: FakeMutationObserver },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let covered = false;
const doc = window.document as unknown as Document;
// Layout fixture: the hang-up button sits at the top-right; a header may cover it.
doc.elementFromPoint = () => (covered ? doc.body : doc.querySelector('[title="Hang up"]'));
const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
// Drag fixture: a 366x600 room and a 200x40 bar placed from its saved fractions.
const ROOM = { w: 366, h: 600 }, BAR = { w: 200, h: 40 };
(window as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
  if (this.getAttribute("data-testid") === "call-overlay") {
    const [fx, fy] = (this.getAttribute("data-pos") ?? "1,1").split(",").map(Number);
    return rect(fx * (ROOM.w - BAR.w), fy * (ROOM.h - BAR.h), BAR.w, BAR.h);
  }
  if (this.firstElementChild?.getAttribute("data-testid") === "call-overlay") return rect(0, 0, ROOM.w, ROOM.h);
  return rect(340, 20, 32, 32);
};

let hungUp = 0;
const call: VoiceCallControls = {
  inCall: true, isStarting: false, botLabel: "Sample Bot", callDuration: 5, isMuted: false, isPaused: false,
  conversationPhase: "listening", toggleCall: () => { hungUp += 1; }, setMuted: () => {}, setPaused: () => {},
  sendNow: () => true, callBot: "owner-bot", sendText: () => true,
  cancelPending: () => true, stopTalking: () => true, micLevel: () => 0, voices: [], voiceId: null, setVoice: () => {},
};
const KEY = "bawthub.callBar.pos";
const TOP_RIGHT = JSON.stringify({ fx: 1, fy: 0 });
const TOP_LEFT = JSON.stringify({ fx: 0, fy: 0 });
const overlay = () => doc.querySelector('[data-testid="call-overlay"]');
const corner = () => overlay()?.getAttribute("data-pos") ?? null;
/** Fire live observers watching `target` (or any, for mutations), then run the
 *  frames queued so far (the mic meter re-queues itself every frame). */
const fire = (list: Observed[], target?: unknown) => act(() => {
  for (const o of list) if (o.live && (target === undefined || o.targets.includes(target))) o.cb();
  for (const f of frames.splice(0)) f();
});

async function mount(botId: string) {
  const { VoiceCallBar } = await import("./VoiceCallBar");
  const { createRoot } = await import("react-dom/client");
  const pane = doc.createElement("div"); doc.body.append(pane);
  const root = createRoot(pane);
  await act(async () => root.render(<VoiceCallBar botId={botId} />));
  return { pane, unmount: () => act(() => root.unmount()) };
}

test("a covered saved top corner drops to the bottom at mount and is saved", async () => {
  window.localStorage.setItem(KEY, TOP_RIGHT);
  covered = true;
  useVoiceCallControls.setState({ controls: call, panes: [] });
  const m = await mount("owner-bot");
  assert.equal(corner(), "1.000,1.000");
  assert.deepEqual(JSON.parse(window.localStorage.getItem(KEY)!), { fx: 1, fy: 1 });
  await m.unmount();
});

test("a clear top dock is kept, then recovers when a viewport resize covers it", async () => {
  window.localStorage.setItem(KEY, TOP_RIGHT);
  covered = false;
  useVoiceCallControls.setState({ controls: call, panes: [] });
  const m = await mount("owner-bot");
  assert.equal(corner(), "1.000,0.000");
  // TASK-2981: no page-wide MutationObserver (it fired on every streamed token).
  assert.equal(mutationObservers.length, 0);
  covered = true;
  await act(() => { window.dispatchEvent(new window.Event("resize")); for (const f of frames.splice(0)) f(); });
  assert.equal(corner(), "1.000,1.000");
  await m.unmount();
});

test("a pane that takes over a clear top dock watches its own size", async () => {
  window.localStorage.setItem(KEY, TOP_LEFT);
  covered = false;
  useVoiceCallControls.setState({ controls: call, panes: ["owner-bot"] });
  const m = await mount("other-bot");
  assert.ok(overlay() === null, "non-owner hides the bar while the owner is mounted");
  // Owner pane closes: this pane hosts the bar, still clear at the top.
  await act(async () => useVoiceCallControls.setState({ panes: ["other-bot"] }));
  assert.equal(corner(), "0.000,0.000");
  // A pane-only resize slides hang-up under the header.
  covered = true;
  await fire(resizeObservers, overlay()!.parentElement);
  assert.equal(corner(), "0.000,1.000");
  // The recovered hang-up still ends the call.
  covered = false;
  await act(async () => (doc.querySelector('[title="Hang up"]') as unknown as HTMLElement).click());
  assert.equal(hungUp, 1);
  await m.unmount();
  useVoiceCallControls.setState({ controls: null, panes: [] });
});

test("dragging across the middle with a caption keeps the bar under the pointer", async () => {
  window.localStorage.setItem(KEY, JSON.stringify({ fx: 1, fy: 0.52 }));
  covered = false;
  // TASK-2948: the pane's only caption is the review card; live words go to the chat.
  useVoiceCallControls.setState({ controls: { ...call, conversationPhase: "review" }, panes: [], pendingSubmit: { text: "turn the lights off", seconds: 5, deadline: Date.now() + 5000 } });
  const m = await mount("owner-bot");
  // TASK-2977: the bar lives in a top layer on <body>, outside the pane's stacking context.
  const layer = doc.querySelector('[data-testid="call-layer"]');
  assert.ok(layer?.parentElement === doc.body, "call layer is portaled to <body>");
  assert.match(layer?.className ?? "", /\bz-\[10300\]/);
  const anchor = () => doc.querySelector('[data-testid="call-caption-anchor"]');
  // The caption is out of flow, so it can never shift the positioned bar.
  assert.match(anchor()?.className ?? "", /\babsolute\b/);
  assert.match(anchor()?.className ?? "", /bottom-full/, "caption sits above a bar in the lower half");
  const bar = doc.querySelector('[data-testid="call-bar"]')!;
  const at = (type: string, y: number) => act(() => {
    bar.dispatchEvent(new window.PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: 250, clientY: y }) as unknown as Event);
  });
  await at("pointerdown", 310);
  await at("pointermove", 286);
  await at("pointerup", 286);
  // Bar top 291.2 - 24 = 267.2 of 560 free: exactly where it was dropped.
  const fy = Number(corner()!.split(",")[1]);
  assert.ok(Math.abs(fy - 267.2 / 560) < 0.002, `fy=${fy}`);
  assert.match(anchor()?.className ?? "", /top-full/, "caption moved below without moving the bar");
  assert.equal(JSON.parse(window.localStorage.getItem(KEY)!).fy.toFixed(3), fy.toFixed(3));
  // A cancelled gesture restores the previous spot.
  await at("pointerdown", 280);
  await at("pointermove", 100);
  await at("pointercancel", 100);
  assert.ok(Math.abs(Number(corner()!.split(",")[1]) - fy) < 0.002);
  await m.unmount();
  useVoiceCallControls.setState({ controls: null, panes: [], liveUserText: "", pendingSubmit: null });
});

test("TASK-2948: live words and the bot's reply no longer show a caption on the bar", async () => {
  covered = false;
  useVoiceCallControls.setState({ controls: { ...call, conversationPhase: "speaking_tts" }, panes: [], liveUserText: "turn the lights", botReply: "Sure, turning" });
  const m = await mount("owner-bot");
  assert.ok(!doc.querySelector('[data-testid="call-caption-anchor"]'));
  await m.unmount();
  useVoiceCallControls.setState({ controls: null, panes: [], liveUserText: "", botReply: "" });
});

test("TASK-2995: review docks on a composer for the call's bot, else stays on the bar", async () => {
  window.localStorage.setItem(KEY, JSON.stringify({ fx: 1, fy: 1 }));
  covered = false;
  const { useCallReviewDocks } = await import("./ComposerCallReview");
  useVoiceCallControls.setState({ controls: { ...call, conversationPhase: "review" }, panes: [], pendingSubmit: { text: "turn the lights off", seconds: 5, deadline: Date.now() + 5000 } });
  const m = await mount("owner-bot");
  const anchor = () => doc.querySelector('[data-testid="call-caption-anchor"]');
  assert.ok(anchor() !== null, "no composer for the call's bot: the bar keeps Cancel / Edit / Send now");
  await act(() => useCallReviewDocks.setState({ docks: { [call.callBot as string]: 1 } }));
  assert.ok(anchor() === null, "a composer for the call's bot docks the review row instead");
  await act(() => useCallReviewDocks.setState({ docks: {} }));
  assert.ok(anchor() !== null);
  await m.unmount();
  useVoiceCallControls.setState({ controls: null, panes: [], pendingSubmit: null });
});
