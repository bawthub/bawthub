import assert from "node:assert/strict";
import test from "node:test";
import { isPendingTurn, terminalTurnStatus } from "../turnLogs";
import { runResumeScan } from "../history/resumeScan";
import { liveTurnMessages, liveTurns } from "../turns/liveTurns";
import { recoverMissedTurnCompletions } from "../turns/recoverMissedTurnCompletions";
import { useChatStore } from "../useChatStore";
import type { TurnCompleteEvent } from "../unifiedEventTypes";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
const botId = "resume-cancellation-tests";
const noop = () => {};

function reset() {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {}, sseStatus: "reconnecting" });
}

test("shared lifecycle classification keeps cancelling nonterminal, including inconsistent timestamps", () => {
  for (const status of ["streaming", "running", "pending", "cancelling"]) {
    assert.equal(isPendingTurn({ status, ended_at: null }), true);
    assert.equal(terminalTurnStatus({ status, ended_at: null }), null);
  }
  assert.equal(terminalTurnStatus({ status: "cancelling", ended_at: "2026-09-27T00:00:00Z" }), null);
  assert.equal(terminalTurnStatus({ status: "cancelled", ended_at: null }), null);
  assert.equal(terminalTurnStatus({}), null);
  assert.equal(terminalTurnStatus({ status: "unrecognized" }), null);
  for (const status of ["completed", "cancelled", "timeout", "error"] as const) {
    assert.equal(isPendingTurn({ status, ended_at: "2026-09-27T00:00:00Z" }), false);
    assert.equal(terminalTurnStatus({ status, ended_at: "2026-09-27T00:00:00Z" }), status);
  }
  assert.equal(terminalTurnStatus({ status: "ok", ended_at: "2026-09-27T00:00:00Z" }), "completed");
});

for (const isAgent of [true, false]) {
  test(`reload resumes a cancelling ${isAgent ? "agent" : "plain HTTP"} turn and preserves partial text`, async (t) => {
    reset();
    t.mock.method(globalThis, "fetch", async (url: unknown) => String(url).includes("?")
      ? Response.json({ turns: [{ id: "cancel-me", status: "cancelling", ended_at: null, trigger_message_id: "user", user_prompt: "go", created_at: "2026-09-27T00:00:00Z" }] })
      : Response.json({ response: "unfinished answer", reasoning: "unfinished reasoning" }));
    const result = await runResumeScan({
      selectedBot: botId, selectedUser: "operator", isAgent,
      mappedMessages: [{ id: "user", role: "user", content: "go" }],
      unlockAndFollow: noop,
    });
    assert.equal(result.isResuming, true);
    assert.deepEqual(result.pendingTurnTriggerMsgIds, ["user"]);
    assert.deepEqual([...liveTurnMessages(botId, null)], [["cancel-me", "user"]]);
    const bot = useChatStore.getState().getBotState(botId);
    assert.equal(bot.partialResponseByUserMsgId.user, "unfinished answer");
    assert.equal(bot.partialReasoningByUserMsgId.user, "unfinished reasoning");
    assert.deepEqual(useChatStore.getState().turnCompletions, {});
  });
}

test("reconnects keep cancelling and unreadable turns alive and deliver the actual terminal status once", async (t) => {
  reset();
  const store = useChatStore.getState();
  store.addActiveTurn(botId, "cancel-me", { sessionId: "thread", userMessageId: "user" });
  store.addActiveTurn(botId, "missing", { userMessageId: "missing-user" });
  const events: TurnCompleteEvent[] = [];
  const listener = (e: Event) => { events.push((e as CustomEvent<TurnCompleteEvent>).detail); };
  window.addEventListener("app:turn-complete", listener);
  const rows: Record<string, object | undefined> = {
    "cancel-me": { id: "cancel-me", bot_id: botId, status: "cancelling", ended_at: null, trigger_message_id: "user" },
  };
  t.mock.method(globalThis, "fetch", async (url: unknown) => {
    const row = rows[String(url).split("/").at(-1)!];
    return row ? Response.json(row) : new Response(null, { status: 404 });
  });
  const reconnect = () => recoverMissedTurnCompletions(useChatStore.getState().activeTurnsByBot, {});
  const live = () => liveTurns(botId).map((turn) => turn.turnId);
  try {
    await reconnect();
    assert.equal(events.length, 0, "a cancelling row and a missing row are not completed turns");
    assert.deepEqual(live(), ["cancel-me", "missing"]);
    rows["cancel-me"] = { id: "cancel-me", bot_id: botId, status: "cancelled", ended_at: "2026-09-27T00:00:01Z" };
    await reconnect();
    assert.deepEqual(events.map((e) => [e.turn_id, e.status, e.session_id, e.was_shown_running]),
      [["cancel-me", "cancelled", "thread", true]]);
    assert.deepEqual(live(), ["missing"], "the missing sibling still needs recovery");
    await reconnect();
    assert.equal(events.length, 1, "repeated reads do not replay completion");
    rows.missing = { id: "missing", bot_id: botId, status: "error", ended_at: "2026-09-27T00:00:02Z" };
    await reconnect();
    assert.deepEqual(events.map((e) => e.status), ["cancelled", "error"]);
    assert.deepEqual(live(), []);
  } finally {
    window.removeEventListener("app:turn-complete", listener);
  }
});
