import assert from "node:assert/strict";
import test from "node:test";

import { useChatStore } from "../useChatStore";
import { dispatchUnifiedEvent } from "../useUnifiedEventStream";
import { setLiteMode } from "./liteMode";
import { registerFocusSurface } from "./focusRegistry";
import { setCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import { onLiteHello, isPromoting } from "./litePromotion";
import { litePromotionDeps } from "./litePromotionDeps";

const win = new EventTarget() as EventTarget & { localStorage: unknown };
const mem = new Map<string, string>();
win.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } };
Object.defineProperty(globalThis, "window", { value: win, configurable: true });

const BOT = "lite-dispatch-bot";
const USER = "operator";
const S = `events:${BOT}:${USER}`;

test("real dispatcher: history read before the completion, buffered frames apply once after hydration", async () => {
  setLiteMode(true);
  registerFocusSurface("pane", BOT);
  setCurrentDisplayedThread(BOT, null, "pane");
  // A pane answers the reconcile with a load we finish by hand; its history
  // does not contain the reply.
  let finishLoad!: () => void;
  window.addEventListener("app:active-history-reconcile", (e) => {
    (e as CustomEvent<{ hydrations: Promise<void>[] }>).detail.hydrations.push(new Promise((r) => { finishLoad = r; }));
  });
  const deps = litePromotionDeps(USER);
  onLiteHello({ lite_focus: [], watermarks: {} }, deps);
  onLiteHello({ lite_focus: [BOT], watermarks: { [S]: "1-0" } }, deps);
  assert.ok(isPromoting(S));

  const frames = [
    { _type: "text_delta", bot_id: BOT, user_id: USER, turn_id: "t1", text: "hi", cursor: [S, "2-0"] },
    { _type: "tool_event", event: "tool_executing", bot_id: BOT, user_id: USER, turn_id: "t1", tool_name: "x", call_id: "c1", ts: 1, cursor: [S, "3-0"] },
    { _type: "turn_complete", bot_id: BOT, user_id: USER, turn_id: "t1", status: "completed", response: "hi", cursor: [S, "4-0"] },
  ];
  const seen: string[] = [];
  const redispatch = deps.redispatch;
  deps.redispatch = (raw) => { seen.push(JSON.parse(raw)._type); redispatch(raw); };
  for (const f of frames) dispatchUnifiedEvent(JSON.stringify(f), USER);
  assert.equal(useChatStore.getState().turnCompletions[`${BOT}:t1`], undefined, "held during hydration");

  finishLoad();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(seen, ["text_delta", "tool_event", "turn_complete"]);
  assert.ok(useChatStore.getState().turnCompletions[`${BOT}:t1`], "completion applied");
  assert.ok(!isPromoting(S));
  setLiteMode(false);
});

test("hydration that outlives the timeout is aborted before the drain", async (t) => {
  setLiteMode(true);
  const B2 = "lite-slow-bot", S2 = `events:${B2}:${USER}`;
  registerFocusSurface("pane2", B2);
  setCurrentDisplayedThread(B2, null, "pane2");
  let signal: AbortSignal | undefined;
  window.addEventListener("app:active-history-reconcile", (e) => {
    const d = (e as CustomEvent<{ botIds: string[]; hydrations: Promise<void>[]; signal: AbortSignal }>).detail;
    if (!d.botIds.includes(B2)) return;
    signal = d.signal;
    d.hydrations.push(new Promise(() => {})); // never finishes
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const deps = litePromotionDeps(USER);
  onLiteHello({ lite_focus: [], watermarks: {} }, deps);
  onLiteHello({ lite_focus: [B2], watermarks: { [S2]: "1-0" } }, deps);
  assert.ok(isPromoting(S2) && signal && !signal.aborted);
  t.mock.timers.tick(12_000);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  // The load's isCurrent() is now false, so its late resume-scan and
  // tool-activity writes no-op (useChatHistory wraps request.isCurrent).
  assert.ok(signal.aborted);
  assert.ok(!isPromoting(S2));
  setLiteMode(false);
});
