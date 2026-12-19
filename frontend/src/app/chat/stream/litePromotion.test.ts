import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { __resetFocusRegistryForTests, getFocusSet, isFocused, registerFocusSurface, subscribeFocus } from "./focusRegistry";
import { __resetPinnedCursorsForTests, recordResumeCursor, resumeQuery, type ResumeCursors } from "./resumeCursor";
import { bufferIfPromoting, interruptPromotions, isPromoting, onLiteHello, resetLitePromotion, type PromotionDeps } from "./litePromotion";
import { clearDisplayedThread, eventTargetsDisplayedThread, getCurrentDisplayedThread, isBotDisplayed, setCurrentDisplayedThread, __resetCurrentDisplayedThreadForTests } from "../threads/currentDisplayedThread";

const SB = "events:b:u";

beforeEach(() => {
  __resetFocusRegistryForTests();
  __resetPinnedCursorsForTests();
  __resetCurrentDisplayedThreadForTests();
  resetLitePromotion();
});

test("focus: two owners of one bot keep it until both release", () => {
  let changes = 0;
  subscribeFocus(() => { changes++; });
  const r1 = registerFocusSurface("p1", "a");
  const r2 = registerFocusSurface("p2", "a");
  r1();
  assert.ok(isFocused("a"));
  r2();
  assert.ok(!isFocused("a"));
  assert.equal(changes, 2);
});

test("focus: switching a pane A→B drops A; closing a split pane drops only its bot", () => {
  const ra = registerFocusSurface("pane", "a");
  const rc = registerFocusSurface("split", "c");
  ra();
  const rb = registerFocusSurface("pane", "b");
  assert.deepEqual(getFocusSet(), ["b", "c"]);
  rc();
  assert.deepEqual(getFocusSet(), ["b"]);
  rb();
});

test("displayed threads: a closed pane no longer counts as on screen", () => {
  setCurrentDisplayedThread("a", null, "p1");
  assert.ok(isBotDisplayed("a"));
  clearDisplayedThread("a", "p1");
  assert.ok(!isBotDisplayed("a"));
  assert.equal(getCurrentDisplayedThread("a"), null);
  // Lite off: an unmounted bot still adopts, as before.
  assert.ok(eventTargetsDisplayedThread("a", "s1"));
});

test("pinned cursor: checkpoints and frames don't advance it; drain does", () => {
  const cursors: ResumeCursors = {};
  const deps = fakeDeps();
  onLiteHello({ lite_focus: [], watermarks: {} }, deps);
  onLiteHello({ lite_focus: ["b"], watermarks: { [SB]: "5-0" } }, deps);
  assert.ok(isPromoting(SB));
  for (const id of ["6-0", "7-0"]) {
    const frame = { _type: "text_delta", bot_id: "b", turn_id: "t", cursor: [SB, id] };
    assert.ok(bufferIfPromoting(JSON.stringify(frame), frame));
    recordResumeCursor(frame);
  }
  recordResumeCursor({ _type: "cursor_checkpoint", cursor: [SB, "8-0"] });
  // A same-stream relay frame is buffered too, so it can't move the cursor.
  const relay = { _type: "ui_navigate", bot_id: "b", cursor: [SB, "9-0"] };
  assert.ok(bufferIfPromoting(JSON.stringify(relay), relay));
  assert.match(decodeURIComponent(resumeQuery()), /"events:b:u":"5-0"/);
  void cursors;
});

test("silent stream: the hello watermark is what a reconnect sends", () => {
  const deps = fakeDeps();
  onLiteHello({ lite_focus: [], watermarks: {} }, deps);
  onLiteHello({ lite_focus: ["b"], watermarks: { [SB]: "0-0" } }, deps);
  interruptPromotions();
  assert.match(decodeURIComponent(resumeQuery()), /"events:b:u":"0-0"/);
});

test("history read before the completion: deltas, tool events and audio all replay", async () => {
  const deps = fakeDeps(); // turnCovered: nothing — history lacked the reply
  onLiteHello({ lite_focus: [], watermarks: {} }, deps);
  onLiteHello({ lite_focus: ["b"], watermarks: { [SB]: "1-0" } }, deps);
  const frames = ["text_delta", "tool_event", "response_audio", "turn_complete"].map((t, i) => (
    { _type: t, bot_id: "b", turn_id: "t1", cursor: [SB, `${i + 2}-0`] }));
  for (const f of frames) bufferIfPromoting(JSON.stringify(f), f);
  deps.release();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(deps.sent.map((r) => JSON.parse(r)._type), ["text_delta", "tool_event", "response_audio", "turn_complete"]);
});

test("a turn the hydrated state already shows complete drops only its heavy frames", async () => {
  const deps = { ...fakeDeps(), turnCovered: (_b: string, t: string) => t === "t1" };
  const sent: string[] = []; deps.redispatch = (raw: string) => { sent.push(raw); };
  const fd = deps;
  onLiteHello({ lite_focus: [], watermarks: {} }, fd);
  onLiteHello({ lite_focus: ["b"], watermarks: { [SB]: "1-0" } }, fd);
  const frames = [
    { _type: "text_delta", bot_id: "b", turn_id: "t1", cursor: [SB, "2-0"] },
    { _type: "turn_complete", bot_id: "b", turn_id: "t1", cursor: [SB, "3-0"] },
    { _type: "text_delta", bot_id: "b", turn_id: "t2", cursor: [SB, "4-0"] },
  ];
  for (const f of frames) bufferIfPromoting(JSON.stringify(f), f);
  fd.release();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent.map((r) => JSON.parse(r)._type + ":" + JSON.parse(r).turn_id), ["turn_complete:t1", "text_delta:t2"]);
});

test("completed turn in history: buffered finalized response_audio still replays", async () => {
  const deps = { ...fakeDeps(), turnCovered: () => true };
  const sent: string[] = []; deps.redispatch = (raw: string) => { sent.push(raw); };
  onLiteHello({ lite_focus: [], watermarks: {} }, deps);
  onLiteHello({ lite_focus: ["b"], watermarks: { [SB]: "1-0" } }, deps);
  const frames = ["text_delta", "response_audio", "tool_event", "turn_complete"].map((t, i) => (
    { _type: t, bot_id: "b", turn_id: "t1", final: true, cursor: [SB, `${i + 2}-0`] }));
  for (const f of frames) bufferIfPromoting(JSON.stringify(f), f);
  deps.release();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent.map((r) => JSON.parse(r)._type), ["response_audio", "tool_event", "turn_complete"]);
});

test("completion during the read is held until hydration finishes", async () => {
  const deps = fakeDeps();
  onLiteHello({ lite_focus: [], watermarks: {} }, deps);
  onLiteHello({ lite_focus: ["b"], watermarks: { [SB]: "1-0" } }, deps);
  const frames = [
    { _type: "text_delta", bot_id: "b", turn_id: "t1", cursor: [SB, "2-0"] },
    { _type: "turn_complete", bot_id: "b", turn_id: "t1", cursor: [SB, "3-0"] },
    { _type: "text_delta", bot_id: "b", turn_id: "t2", cursor: [SB, "4-0"] },
  ];
  for (const f of frames) bufferIfPromoting(JSON.stringify(f), f);
  assert.deepEqual(deps.sent, []);
  deps.release();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(deps.sent.map((r) => JSON.parse(r)._type + ":" + JSON.parse(r).turn_id), ["text_delta:t1", "turn_complete:t1", "text_delta:t2"]);
  assert.ok(!isPromoting(SB));
});

test("reconnect mid-promotion discards the buffer, keeps the pin, and restarts on the next hello", async () => {
  const deps = fakeDeps();
  onLiteHello({ lite_focus: [], watermarks: {} }, deps);
  onLiteHello({ lite_focus: ["b"], watermarks: { [SB]: "1-0" } }, deps);
  const f = { _type: "turn_complete", bot_id: "b", turn_id: "t1", cursor: [SB, "2-0"] };
  bufferIfPromoting(JSON.stringify(f), f);
  interruptPromotions();
  deps.release(); // the stale hydration finishing must not drain anything
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(deps.sent, []);
  assert.match(decodeURIComponent(resumeQuery()), /"events:b:u":"1-0"/);
  // Server echoes its (rewound) position; promotion restarts and the replay buffers.
  onLiteHello({ lite_focus: ["b"], watermarks: { [SB]: "1-0" } }, deps);
  assert.ok(isPromoting(SB));
  bufferIfPromoting(JSON.stringify(f), f);
  deps.release();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(deps.sent.length, 1);
});

test("demotion evicts the bot that left", () => {
  const deps = fakeDeps();
  onLiteHello({ lite_focus: ["a", "b"], watermarks: {} }, deps);
  onLiteHello({ lite_focus: ["a"], watermarks: {} }, deps);
  assert.deepEqual(deps.evicted, ["b"]);
});

function fakeDeps(): PromotionDeps & { sent: string[]; evicted: string[]; release: () => void } {
  let waiting: (() => void)[] = [];
  const deps = {
    sent: [] as string[],
    evicted: [] as string[],
    hydrate: () => new Promise<void>((r) => { waiting.push(r); }),
    redispatch: (raw: string) => { deps.sent.push(raw); },
    evict: (bot: string) => { deps.evicted.push(bot); },
    release: () => { const w = waiting; waiting = []; for (const r of w) r(); },
  };
  return deps;
}
