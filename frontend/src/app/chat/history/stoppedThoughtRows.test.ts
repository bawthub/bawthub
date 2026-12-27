import assert from "node:assert/strict";
import test from "node:test";

import type { Message } from "../useChatStore";
import { backfillFromTurnLogs } from "./turnLogBackfill";
import { addStoppedThoughtRows, stoppedThoughtCandidates } from "./stoppedThoughtRows";
import type { TurnLogRecord } from "../turnLogs";
import { sortMessages } from "./messageMerge";

const SERVER_ID = "aad4b004-0559-454a-8e1b-3722e929b300";
const REASONING = "Reasoning produced before the user pressed Stop.";

const stoppedTurn: TurnLogRecord = {
  id: "turn-delivery-84bf",
  created_at: "2026-10-22T08:00:00-04:00",
  ended_at: "2026-10-22T08:00:42-04:00",
  status: "aborted",
  end_reason: "aborted",
  response_preview: "",
  trigger_message_id: "u1",
  assistant_message_id: SERVER_ID,
  model: "nova-model",
};

const history: Message[] = [
  { id: "u1", role: "user", content: "stop me", timestamp: "2026-10-22T08:00:00-04:00" },
  { id: "u2", role: "user", content: "next prompt", timestamp: "2026-10-22T08:05:00-04:00" },
];

test("only ended, stopped, answer-less turns with a visible trigger and no row qualify", () => {
  assert.deepEqual(stoppedThoughtCandidates(history, [stoppedTurn]).map((t) => t.id), [stoppedTurn.id]);
  for (const turn of [
    { ...stoppedTurn, ended_at: null },
    { ...stoppedTurn, status: "ok", end_reason: "stop" },
    { ...stoppedTurn, response_preview: "partial answer" },
    { ...stoppedTurn, trigger_message_id: "foreign-user" },
    { ...stoppedTurn, assistant_message_id: undefined },
    { ...stoppedTurn, reply_hidden: true }, // TASK-4223: deleted by the user
  ]) {
    assert.deepEqual(stoppedThoughtCandidates(history, [turn]), []);
  }
  const alreadyThere = [...history, { id: SERVER_ID, role: "assistant" as const, content: "" }];
  assert.deepEqual(stoppedThoughtCandidates(alreadyThere, [stoppedTurn]), []);
});

test("TASK-1267 regression: reload restores the stopped thought-only row under its server id", async () => {
  const next = await addStoppedThoughtRows(history, [stoppedTurn], async () => REASONING);
  assert.deepEqual(next.map((m) => m.id), ["u1", SERVER_ID, "u2"]);
  const row = next[1];
  assert.equal(row.content, "");
  assert.equal(row.reasoning, REASONING);
  assert.equal(row.stopped, true);
  assert.equal(row.replyToMessageId, "u1");
  assert.equal(row.model, "nova-model");
});

test("no reasoning on the turn log means no synthetic row", async () => {
  const next = await addStoppedThoughtRows(history, [stoppedTurn], async () => null);
  assert.equal(next, history);
});

test("TASK-3436: a stopped turn that only ran tools gets its row back above the next prompt", async () => {
  const next = await addStoppedThoughtRows(history, [stoppedTurn], async () => ({ reasoning: null, hasTools: true }));
  assert.deepEqual(next.map((m) => m.id), ["u1", SERVER_ID, "u2"]);
  assert.equal(next[1].stopped, true);
  assert.equal(next[1].replyToMessageId, "u1");
  assert.equal("reasoning" in next[1], false);
  const none = await addStoppedThoughtRows(history, [stoppedTurn], async () => ({ reasoning: null, hasTools: false }));
  assert.equal(none, history);
});

test("TASK-3436: a message sent mid-turn and re-run after Stop sorts below the stopped row on reload", async () => {
  const midTurn: Message = { id: "u-mid", role: "user", content: "queued", timestamp: "2026-10-22T08:00:10-04:00" };
  const next = await addStoppedThoughtRows([history[0], midTurn], [stoppedTurn], async () => ({ reasoning: null, hasTools: true }));
  assert.deepEqual(sortMessages(next).map((m) => m.id), ["u1", SERVER_ID, "u-mid"]);
  // The turn log can start before the stored trigger row; the row still follows its trigger.
  const early = { ...stoppedTurn, created_at: "2026-10-22T07:59:58-04:00" };
  const again = await addStoppedThoughtRows([history[0], midTurn], [early], async () => ({ reasoning: null, hasTools: true }));
  assert.deepEqual(sortMessages(again).map((m) => m.id), ["u1", SERVER_ID, "u-mid"]);
});

test("backfill restores the row in a selected thread and marks persisted stopped rows", async () => {
  const originalFetch = globalThis.fetch;
  const partialStop: TurnLogRecord = {
    ...stoppedTurn,
    id: "turn-partial",
    trigger_message_id: "u2",
    assistant_message_id: "a2",
    response_preview: "half an answer",
  };
  globalThis.fetch = async () => new Response(JSON.stringify({ turns: [partialStop, stoppedTurn] }));
  try {
    const result = await backfillFromTurnLogs({
      selectedBot: "nova",
      selectedUser: "operator",
      usedUserFilter: true,
      mappedMessages: [...history, { id: "a2", role: "assistant", content: "half an answer" }],
      nextHasMore: false,
      nextOldestTimestamp: null,
      synthesizeMissingMessages: false,
      fetchTurnReasoning: async (turnId) => (turnId === stoppedTurn.id ? REASONING : null),
    });
    assert.deepEqual(result.mappedMessages.map((m) => m.id), ["u1", SERVER_ID, "u2", "a2"]);
    assert.equal(result.mappedMessages[1].stopped, true);
    assert.equal(result.mappedMessages[3].stopped, true, "persisted partial row gets the same marker");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
