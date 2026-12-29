import assert from "node:assert/strict";
import test from "node:test";
import type { Message, TurnCompaction } from "../messageTypes";
import { handleTurnStart } from "../commitServerOriginatedTurn";
import { hydrateActiveTurnsForDisplayedThreads } from "../useActiveTurnsReconcile";
import { handleTurnComplete } from "../useUnifiedEventStream";
import { handleUpstreamStatus } from "../unifiedUpstreamStatusHandler";
import { __resetCurrentDisplayedThreadForTests, setCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import { useChatStore } from "../useChatStore";
import { parseTurnUsageEvent } from "../usage/turnUsageEvent";
import type { UpstreamPhase } from "../unifiedEventTypes";
import { compactionMarkers, parseCompactions, useLiveCompactions } from "./inlineCompaction";
import { messageAutoNewLabel, messageCompactionOutcome } from "./InlineCompactionStatus";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
const bot = "inline-compaction-test";
const open = (at: number, offset: number): TurnCompaction => ({ started_at: at, ended_at: null, outcome: null, text_offset: offset });
const done = (at: number, offset: number, outcome: TurnCompaction["outcome"] = "success"): TurnCompaction =>
  ({ ...open(at, offset), ended_at: at + 5, outcome });
const live = (turn: string) => useLiveCompactions.getState().byPrompt[`${bot}:prompt-${turn}`]?.entries;
const states = (turn: string, running = true) => compactionMarkers(live(turn), running).map((marker) => marker.state);
const start = (turn: string) => handleTurnStart({ _type: "turn_start", bot_id: bot, turn_id: turn,
  session_id: "s", trigger_message_id: `prompt-${turn}`, user_id: "tester", role: "user", content: "go", ts: 10 });
const phase = (turn: string, value: UpstreamPhase, ts: number, compactions?: TurnCompaction[]) => handleUpstreamStatus({
  _type: "upstream_status", bot_id: bot, turn_id: turn, trigger_message_id: `prompt-${turn}`, user_id: "tester",
  phase: value, state: value, text: "", ts, compactions });

test("each compaction shows while it runs, settles in place, and a replay cannot undo it", () => {
  start("two");
  phase("two", "compacting", 20, [open(20, 5)]);
  assert.deepEqual(states("two"), ["compacting"]);
  phase("two", "waiting_model", 25, [done(20, 5)]);
  phase("two", "compacting", 40, [done(20, 5), open(40, 9)]);
  assert.deepEqual(states("two"), ["success", "compacting"]);
  phase("two", "streaming", 45, [done(20, 5), done(40, 9)]);
  assert.deepEqual(states("two"), ["success", "success"]);
  const settled = live("two");
  phase("two", "compacting", 20, [open(20, 5)]);
  phase("two", "compacting", 40, [done(20, 5), open(40, 9)]);
  assert.equal(live("two"), settled);
});

test("a finished reply keeps only results, and a compaction cut off by the turn's end disappears", () => {
  const list = [done(1, 0, "failed"), { ...done(2, 0), outcome: null }, open(3, 0)];
  assert.deepEqual(compactionMarkers(list, true).map((m) => m.state), ["failed", "pending", "compacting"]);
  assert.deepEqual(compactionMarkers(list, false).map((m) => m.state), ["failed"]);
  assert.equal(parseCompactions([{ started_at: "x" }, null]), undefined);
});

test("one marker per compaction: the row under the reply is only for turns without a recorded place", () => {
  const reply = (compactions?: TurnCompaction[]): Message => ({ role: "assistant", content: "x", tokenUsage: {
    input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0,
    context_action: "compact", context_action_outcome: "success", compactions } });
  assert.equal(messageCompactionOutcome(reply()), "success");
  assert.equal(messageCompactionOutcome(reply([open(3, 0)])), "success");
  assert.equal(messageCompactionOutcome(reply([done(3, 0)])), null);
});

test("live usage keeps the list, also when it has no context measurement", () => {
  const usage = (token_usage: unknown) => parseTurnUsageEvent({ turn_id: "t", bot_id: bot, token_usage })?.usage.compactions;
  assert.deepEqual(usage({ input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0, compactions: [done(3, 4)] }), [done(3, 4)]);
  assert.deepEqual(usage({ compactions: [done(3, 4)] }), [done(3, 4)]);
});

test("a completed turn takes no more markers", () => {
  start("ended");
  handleTurnComplete({ _type: "turn_complete", bot_id: bot, turn_id: "ended", user_id: "tester", status: "completed", session_id: "s", ts: 99 });
  phase("ended", "compacting", 100, [open(100, 0)]);
  assert.equal(live("ended"), undefined);
});

test("a reload mid-turn restores markers from the live phase, or from the usage checkpoint", async (t) => {
  __resetCurrentDisplayedThreadForTests();
  setCurrentDisplayedThread(bot, null);
  useChatStore.getState().setMessages(bot, ["prompt-phase", "prompt-usage"].map((id, i) => ({ id, role: "user" as const, content: "go", timestamp: 100 + i })));
  const row = (turn: string, extra: object) => ({ id: turn, bot_id: bot, user_id: "tester", trigger_message_id: `prompt-${turn}`,
    created_at: new Date(100_000).toISOString(), ended_at: null, ...extra });
  t.mock.method(globalThis, "fetch", async () => Response.json({ turns: [
    row("phase", { live_phase: { phase: "compacting", since: 120, text: "", compactions: [done(110, 3), open(120, 6)] } }),
    row("usage", { token_usage: { compactions: [done(110, 3)] } }),
  ] }));
  await hydrateActiveTurnsForDisplayedThreads();
  assert.deepEqual(states("phase"), ["success", "compacting"]);
  assert.deepEqual(states("usage"), ["success"]);
  __resetCurrentDisplayedThreadForTests();
});

test("a turn that started over says what was left behind", () => {
  const label = (usage: Record<string, unknown>) => {
    const parsed = parseTurnUsageEvent({ turn_id: "t", trigger_message_id: "u", bot_id: bot, ts: 1, token_usage: {
      input_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 2, ...usage } });
    return messageAutoNewLabel({ role: "assistant", tokenUsage: parsed!.usage } as Message);
  };
  assert.equal(label({ context_action: "auto_new", context_action_percent: 0, context_action_reason: "model_window" }),
    "Older messages left out: chat too long for this model");
  assert.equal(label({ context_action: "auto_new", context_action_percent: 85, context_action_reason: "compact" }),
    "Started a fresh session (context was at 85% of compact size)");
  assert.equal(label({ context_action: "auto_new", context_action_percent: 0, context_action_reason: "idle_gap" }), "Started a fresh session");
  assert.equal(label({ context_action: "compact", context_action_outcome: "success" }), null);
});
