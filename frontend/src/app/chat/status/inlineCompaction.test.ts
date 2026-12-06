import assert from "node:assert/strict";
import test from "node:test";
import { handleTurnStart } from "../commitServerOriginatedTurn";
import { handleSessionReset, handleTurnComplete } from "../useUnifiedEventStream";
import { handleUpstreamStatus } from "../unifiedUpstreamStatusHandler";
import { recoverMissedTurnCompletions } from "../turns/recoverMissedTurnCompletions";
import { useExternalTurnRegistry } from "../threads/externalTurnRegistry";
import type { TurnCompleteEvent, UpstreamPhase } from "../unifiedEventTypes";
import { selectInlineCompaction, useInlineCompactions } from "./inlineCompaction";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
const bot = "inline-compaction-test";
const session = "compaction-thread";
const tokenUsage = { input_tokens: 1, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0, context_action: "compact" };
const show = (turn: string, botId = bot, sessionId: string | null = session) => selectInlineCompaction(
  useInlineCompactions.getState().entries, useExternalTurnRegistry.getState().turnsByThread,
  botId, sessionId, new Set([`prompt-${turn}`]), `prompt-${turn}`,
);
const start = (turn: string) => handleTurnStart({ _type: "turn_start", bot_id: bot, turn_id: turn,
  session_id: session, trigger_message_id: `prompt-${turn}`, user_id: "tester", role: "user", content: "/compact", ts: 10 });
const phase = (turn: string, value: UpstreamPhase, ts: number) => handleUpstreamStatus({ _type: "upstream_status",
  bot_id: bot, turn_id: turn, trigger_message_id: `prompt-${turn}`, user_id: "tester", phase: value, state: value, text: "", ts });
const complete = (turn: string, usage?: TurnCompleteEvent["token_usage"], status: TurnCompleteEvent["status"] = "completed") =>
  handleTurnComplete({ _type: "turn_complete", bot_id: bot, turn_id: turn, user_id: "tester", status,
    session_id: session, ts: 99, token_usage: usage });

test("phase switches to neutral, then settles only from matching terminal usage", () => {
  start("main");
  phase("main", "compacting", 20);
  const live = show("main");
  assert.equal(live?.state, "compacting");
  assert.equal(show("main", bot, "other-thread"), null);
  assert.equal(show("main", "other-bot", session), null);
  phase("main", "compacting", 21);
  assert.equal(show("main"), live);
  phase("main", "streaming", 22);
  assert.equal(show("main")?.state, "pending");
  phase("main", "compacting", 21);
  assert.equal(show("main")?.state, "pending");
  complete("wrong-turn", { ...tokenUsage, ...{ context_action_outcome: "success" } });
  assert.equal(show("main")?.state, "pending");
  complete("main", { ...tokenUsage, ...{ context_action_outcome: "success", context_action_pre_tokens: 9000 } });
  assert.equal(show("main")?.state, "success");
  assert.equal(show("main")?.startedAt, 20);
  complete("main", { ...tokenUsage, ...{ context_action_outcome: "failed" } });
  phase("main", "compacting", 100);
  assert.equal(show("main")?.state, "success");
});

test("a mid-turn outcome on the next phase settles the compaction before turn_complete", () => {
  const outcomePhase = (turn: string, outcome: "success" | "failed" | null, ts: number) => handleUpstreamStatus({
    _type: "upstream_status", bot_id: bot, turn_id: turn, trigger_message_id: `prompt-${turn}`, user_id: "tester",
    phase: "waiting_model", state: "waiting_model", text: "", compaction_outcome: outcome, ts });
  for (const outcome of ["success", "failed"] as const) {
    const turn = `mid-${outcome}`;
    start(turn);
    phase(turn, "compacting", 20);
    outcomePhase(turn, outcome, 21);
    assert.equal(show(turn)?.state, outcome);
    // The turn keeps going; later phases and the terminal event don't undo it.
    phase(turn, "reasoning", 22);
    complete(turn, { ...tokenUsage, ...{ context_action_outcome: outcome } });
    assert.equal(show(turn)?.state, outcome);
  }
  // A phase without an outcome still leaves it pending, and a late outcome settles it.
  start("mid-late");
  phase("mid-late", "compacting", 20);
  outcomePhase("mid-late", null, 21);
  assert.equal(show("mid-late")?.state, "pending");
  outcomePhase("mid-late", "success", 22);
  assert.equal(show("mid-late")?.state, "success");
});

test("absence, explicit failure, cancel and timeout are not compaction successes", () => {
  for (const [turn, outcome, status, expected] of [
    ["failed", "failed", "error", "failed"], ["no-evidence", undefined, "completed", undefined],
    ["cancel", "success", "cancelled", undefined], ["expired", "success", "timeout", undefined],
  ] as const) {
    start(turn);
    phase(turn, "compacting", 20);
    assert.equal(show(turn)?.state, "compacting");
    complete(turn, { ...tokenUsage, ...{ context_action_outcome: outcome } }, status);
    assert.equal(show(turn)?.state, expected);
  }
});

test("a missing session does not borrow the selected thread, and phase-before-start can resolve later", () => {
  phase("late-start", "compacting", 20);
  assert.equal(show("late-start"), null);
  assert.equal(show("late-start", bot, null)?.state, "compacting");
  start("late-start");
  assert.equal(show("late-start")?.state, "compacting");
  complete("late-start", { ...tokenUsage, ...{ context_action_outcome: "success" } });
  assert.equal(show("late-start")?.state, "success");
});

test("reconnect uses exact terminal evidence, even after the visible upstream phase cleared", async (t) => {
  for (const turn of ["recover-yes", "recover-no"]) {
    start(turn);
    phase(turn, "compacting", 20);
    phase(turn, "streaming", 21);
  }
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const id = url.split("/").at(-1);
    return Response.json({ id, bot_id: bot, status: "ok", token_usage: id === "recover-yes"
      ? { context_action: "compact", context_action_outcome: "success" } : { context_action: "compact" } });
  });
  await recoverMissedTurnCompletions({}, {});
  assert.equal(show("recover-yes")?.state, "success");
  assert.equal(show("recover-no"), null);
  assert.notEqual(show("main"), null);
});

test("session reset clears the old inline result", () => {
  start("reset");
  phase("reset", "compacting", 20);
  handleSessionReset({ _type: "session_reset", bot_id: bot, user_id: "tester", ts: 35 });
  phase("reset", "compacting", 21);
  assert.equal(show("reset"), null);
});
