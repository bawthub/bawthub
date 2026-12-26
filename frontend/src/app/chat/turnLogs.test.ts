import assert from "node:assert/strict";
import test from "node:test";
import { fetchTurnLog, fetchTurnLogs, terminalTurnStatus, turnLogToCompletion } from "./turnLogs";

test("turn-log statuses map onto turn_complete statuses, including aborted (TASK-1317)", () => {
  assert.equal(terminalTurnStatus({ status: "ok" }), "completed");
  assert.equal(terminalTurnStatus({ status: "aborted" }), "cancelled");
  assert.equal(terminalTurnStatus({ status: "failed" }), "error");
  assert.equal(terminalTurnStatus({ status: "timeout" }), "timeout");
});

test("live, cancelling, unfinished and unknown rows are not completion evidence", () => {
  assert.equal(terminalTurnStatus({ status: "streaming" }), null);
  assert.equal(terminalTurnStatus({ status: "cancelling", ended_at: "2026-10-23T22:33:15Z" }), null);
  assert.equal(terminalTurnStatus({ status: "aborted", ended_at: null }), null);
  assert.equal(terminalTurnStatus({ status: "mystery" }), null);
  assert.equal(terminalTurnStatus({}), null);
});

test("a failed read is null, never an empty list", async (t) => {
  const params = new URLSearchParams({ bot_id: "bot-a" });
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response("err", { status: 502 }));
  assert.equal(await fetchTurnLogs(params), null);
  assert.equal(await fetchTurnLog("turn-a"), null);
  fetchMock.mock.mockImplementation(async () => { throw new Error("network"); });
  assert.equal(await fetchTurnLogs(params), null);
  assert.equal(await fetchTurnLog("turn-a"), null);
  fetchMock.mock.mockImplementation(async () => new Response("{}"));
  assert.deepEqual(await fetchTurnLogs(params), []);
});

test("a finished row becomes the missed turn_complete; known ids win over the row", () => {
  const row = {
    id: "turn-a", status: "ok", ended_at: "2026-10-23T22:33:15Z", trigger_message_id: "um-a",
    assistant_message_id: "row-reply", session_id: "row-session", user_id: "row-user", model: "sonnet",
    lane: "side", response_preview: "The reply's opening",
  };
  assert.deepEqual(turnLogToCompletion(row, "bot-a"), {
    _type: "turn_complete", bot_id: "bot-a", turn_id: "turn-a", user_id: "row-user",
    session_id: "row-session", assistant_message_id: "row-reply", status: "completed",
    ts: Date.parse(row.ended_at) / 1000, lane: "side", model: "sonnet", from_saved_row: true,
  }, "a preview must never stand in for a completed turn's reply");
  assert.equal(turnLogToCompletion({ ...row, response: "The whole reply" }, "bot-a")?.response_text, "The whole reply");
  const known = turnLogToCompletion(row, "bot-a", { userId: "user", sessionId: "session", assistantMessageId: "reply" });
  assert.deepEqual([known?.user_id, known?.session_id, known?.assistant_message_id], ["user", "session", "reply"]);
  assert.equal(turnLogToCompletion({ ...row, status: "streaming", ended_at: null }, "bot-a"), null);
  assert.equal(turnLogToCompletion({ ...row, id: undefined }, "bot-a"), null);
});

test("a failed row carries its saved text, but never a shortened one", () => {
  const failed = { id: "turn-a", status: "error", ended_at: "2026-10-23T22:33:15Z", response_preview: "Out of quota" };
  assert.equal(turnLogToCompletion(failed, "bot-a")?.response_text, "Out of quota");
  assert.equal(turnLogToCompletion({ ...failed, response_preview_truncated: true }, "bot-a")?.response_text, undefined);
  assert.equal(turnLogToCompletion({ ...failed, response: "Whole text" }, "bot-a")?.response_text, "Whole text");
});
